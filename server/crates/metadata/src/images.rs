//! On-disk image cache: TMDB originals downloaded once, resized variants on demand.

use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use image::{
    ImageEncoder,
    codecs::{jpeg::JpegEncoder, png::PngEncoder},
    imageops::FilterType,
};

use crate::{
    Error, Result,
    fetch::{
        DiskBudget, FAIL_TTL_PERMANENT, FAIL_TTL_TRANSIENT, FailCache, FetchError, SingleFlight,
        read_capped, touch, write_atomic,
    },
};

pub const DEFAULT_IMAGE_BASE: &str = "https://image.tmdb.org/t/p/original";
/// Allowed output widths. Anything above the largest means "original". 1920 is the Home
/// billboard on a 1920×1080 TV (#416): about 1780 px drawn, so 1280 was stretched.
pub const WIDTHS: &[u32] = &[92, 185, 342, 500, 780, 1280, 1920];
const JPEG_QUALITY: u8 = 85;
/// Largest TMDB original we download (the biggest real one is ~4 MB).
pub const MAX_REMOTE_IMAGE_BYTES: u64 = 32 * 1024 * 1024;
/// Wall-clock limit for one TMDB download, body included.
pub const REMOTE_IMAGE_DEADLINE: Duration = Duration::from_secs(30);
/// Default disk budget of the image cache (`image_cache_max_mb`).
pub const DEFAULT_CACHE_MAX_BYTES: u64 = 4096 * 1024 * 1024;
/// Most files kept in the image cache, whatever their size.
pub const CACHE_MAX_FILES: u64 = 200_000;
/// Decoder limits for resizing: no side over 16k px, no more than 512 MiB of pixels.
const MAX_DECODE_SIDE: u32 = 16_384;
const MAX_DECODE_ALLOC: u64 = 512 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageKind {
    Poster,
    Backdrop,
    Profile,
    Still,
    /// A title's logo art (#350): transparent, so resized copies stay PNG with their alpha.
    Logo,
}

impl ImageKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Poster => "poster",
            Self::Backdrop => "backdrop",
            Self::Profile => "profile",
            Self::Still => "still",
            Self::Logo => "logo",
        }
    }

    /// Resized copies are PNG (alpha kept) for logos, JPEG for everything else.
    fn keeps_alpha(self) -> bool {
        self == Self::Logo
    }
}

/// Clamp a requested width to the allowlist: smallest allowed >= `w`;
/// `0` or beyond the largest → `None` (original).
pub fn clamp_width(w: u32) -> Option<u32> {
    if w == 0 {
        return None;
    }
    WIDTHS.iter().copied().find(|a| *a >= w)
}

/// Disk cache of TMDB images. Downloads are size- and time-capped, concurrent requests for one
/// file collapse into one download or resize, recent failures are remembered for a while, and
/// the directory is kept under a disk budget (least recently used files go first).
#[derive(Debug, Clone)]
pub struct ImageCache {
    root: PathBuf,
    base: String,
    http: reqwest::Client,
    flights: Arc<SingleFlight>,
    failures: Arc<FailCache>,
    budget: Arc<DiskBudget>,
    max_bytes: u64,
    /// Downloads from TMDB at once, server-wide: distinct images don't collapse into one flight,
    /// so a client walking many paths could otherwise open any number of connections (#128).
    downloads: Arc<tokio::sync::Semaphore>,
    /// Resizes at once (CPU-bound, on the blocking pool).
    resizes: Arc<tokio::sync::Semaphore>,
}

/// See [`ImageCache::downloads`] / [`ImageCache::resizes`].
pub const MAX_CONCURRENT_DOWNLOADS: usize = 8;
pub const MAX_CONCURRENT_RESIZES: usize = 4;

impl ImageCache {
    /// `data_dir` is the Reel data directory; files live under `data_dir/images`.
    pub fn new(data_dir: &Path) -> Self {
        Self::with_base_url(data_dir, DEFAULT_IMAGE_BASE)
    }

    pub fn with_base_url(data_dir: &Path, base: impl Into<String>) -> Self {
        let root = data_dir.join("images");
        Self {
            budget: Arc::new(DiskBudget::new(
                vec![root.clone()],
                DEFAULT_CACHE_MAX_BYTES,
                CACHE_MAX_FILES,
            )),
            root,
            base: base.into().trim_end_matches('/').to_string(),
            http: reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .timeout(REMOTE_IMAGE_DEADLINE)
                .build()
                .expect("reqwest client"),
            flights: Arc::default(),
            failures: Arc::default(),
            max_bytes: MAX_REMOTE_IMAGE_BYTES,
            downloads: Arc::new(tokio::sync::Semaphore::new(MAX_CONCURRENT_DOWNLOADS)),
            resizes: Arc::new(tokio::sync::Semaphore::new(MAX_CONCURRENT_RESIZES)),
        }
    }

    /// Disk budget for the whole cache (originals and resized copies); `0` = unlimited.
    pub fn with_budget(mut self, max_bytes: u64, max_files: u64) -> Self {
        self.budget = Arc::new(DiskBudget::new(
            vec![self.root.clone()],
            max_bytes,
            max_files,
        ));
        self
    }

    /// Largest original accepted from TMDB.
    pub fn with_max_download(mut self, max_bytes: u64) -> Self {
        self.max_bytes = max_bytes;
        self
    }

    /// The budget, for maintenance and tests.
    pub fn budget(&self) -> &DiskBudget {
        &self.budget
    }

    /// Keys being downloaded or resized right now.
    pub fn in_flight(&self) -> usize {
        self.flights.in_flight()
    }

    /// Return a cached file for a TMDB `source` (`/abc.jpg`) at `width`. Width is
    /// clamped to [`WIDTHS`]; `0`/large → the original file. `file://` sources are
    /// refused: use [`ImageCache::get_in`], which confines them to library roots.
    pub async fn get(&self, kind: ImageKind, source: &str, width: u32) -> Result<PathBuf> {
        self.get_in(kind, source, width, &[]).await
    }

    /// Like [`ImageCache::get`], but `file:///abs/path` local artwork is allowed when
    /// its fully resolved path (symlinks followed) lies under one of `roots` and the
    /// file starts with JPEG/PNG/WebP magic bytes. Anything else is `PermissionDenied`.
    pub async fn get_in(
        &self,
        kind: ImageKind,
        source: &str,
        width: u32,
        roots: &[PathBuf],
    ) -> Result<PathBuf> {
        let Some(w) = clamp_width(width) else {
            return self.original(kind, source, roots).await;
        };
        let name = file_key(source);
        let ext = if kind.keeps_alpha() { "png" } else { "jpg" };
        let out = self
            .root
            .join(format!("w{w}"))
            .join(kind.as_str())
            .join(format!("{name}.{ext}"));
        if out.exists() {
            touch(&out).await;
            return Ok(out);
        }
        // #497: a TMDB image nobody fetched yet comes from TMDB's own size (a w342 poster is
        // ~50 KB) instead of the original (often 1-4 MB), unless the original is already here.
        if let Some((sized, tw)) = self.sized(kind, source, w).await {
            if tw == w {
                return Ok(sized);
            }
            return self.resized(sized, out, w, kind).await;
        }
        let orig = self.original(kind, source, roots).await?;
        let _g = self.flights.lock(&out.to_string_lossy()).await;
        if out.exists() {
            return Ok(out);
        }
        self.resized(orig, out, w, kind).await
    }

    /// Resize `src` into `out` (one at a time per file, [`MAX_CONCURRENT_RESIZES`] overall).
    /// A source that isn't wider than `w` is served as it is.
    async fn resized(
        &self,
        src: PathBuf,
        out: PathBuf,
        w: u32,
        kind: ImageKind,
    ) -> Result<PathBuf> {
        let orig = src;
        let _g = self.flights.lock(&out.to_string_lossy()).await;
        if out.exists() {
            return Ok(out);
        }
        let _slot = self.resizes.acquire().await.expect("semaphore open");
        let (src, dst, alpha) = (orig.clone(), out.clone(), kind.keeps_alpha());
        let res = tokio::task::spawn_blocking(move || resize_to(&src, &dst, w, alpha))
            .await
            .map_err(|e| Error::Other(e.to_string()))?;
        match res? {
            Some(size) => {
                self.budget.added(size).await;
                Ok(out)
            }
            // Source already narrower than requested: serve original.
            None => Ok(orig),
        }
    }

    fn original_path(&self, kind: ImageKind, source: &str) -> PathBuf {
        self.root
            .join("orig")
            .join(kind.as_str())
            .join(file_key(source))
    }

    /// TMDB's own copy of `source` at the smallest TMDB size at least `w` wide, with that size.
    /// `None` (use the original) for local art, when the original is already cached, when TMDB
    /// has no such size for this kind, when the base isn't TMDB's `…/original`, or when the
    /// sized download failed recently.
    async fn sized(&self, kind: ImageKind, source: &str, w: u32) -> Option<(PathBuf, u32)> {
        if source.starts_with("file://") {
            return None;
        }
        let prefix = self.base.strip_suffix("/original")?;
        let tw = tmdb_size(kind, w)?;
        let path = self
            .root
            .join(format!("tmdb-w{tw}"))
            .join(kind.as_str())
            .join(file_key(source));
        if path.exists() {
            touch(&path).await;
            return Some((path, tw));
        }
        if self.original_path(kind, source).exists() {
            return None;
        }
        let key = path.to_string_lossy().into_owned();
        let _g = self.flights.lock(&key).await;
        if path.exists() {
            return Some((path, tw));
        }
        if self.failures.get(&key).is_some() {
            return None;
        }
        let url = format!("{prefix}/w{tw}/{}", source.trim_start_matches('/'));
        let res = match self.download(&url).await {
            Ok(bytes) => write_atomic(&path, &bytes)
                .await
                .map(|()| bytes.len() as u64)
                .map_err(Error::from),
            Err(e) => Err(e),
        };
        match res {
            Ok(len) => {
                self.budget.added(len).await;
                Some((path, tw))
            }
            Err(e) => {
                tracing::debug!(%source, tw, "sized TMDB image failed, using the original: {e}");
                self.failures.put(&key, None, FAIL_TTL_TRANSIENT);
                None
            }
        }
    }

    async fn original(&self, kind: ImageKind, source: &str, roots: &[PathBuf]) -> Result<PathBuf> {
        if let Some(p) = source.strip_prefix("file://") {
            return confine_local(Path::new(p), roots).await;
        }
        let path = self.original_path(kind, source);
        if path.exists() {
            touch(&path).await;
            return Ok(path);
        }
        let key = path.to_string_lossy().into_owned();
        let _g = self.flights.lock(&key).await;
        // whoever held the key before us may have fetched it, or failed
        if path.exists() {
            return Ok(path);
        }
        if let Some(f) = self.failures.get(&key) {
            return Err(match f.status {
                Some(s) => Error::Status(s),
                None => Error::Rejected("image fetch failed recently".into()),
            });
        }
        let url = format!("{}/{}", self.base, source.trim_start_matches('/'));
        match self.download(&url).await {
            Ok(bytes) => {
                write_atomic(&path, &bytes).await?;
                self.budget.added(bytes.len() as u64).await;
                Ok(path)
            }
            Err(e) => {
                let (status, ttl) = match &e {
                    Error::Status(s) if (400..500).contains(s) => (Some(*s), FAIL_TTL_PERMANENT),
                    Error::Status(s) => (Some(*s), FAIL_TTL_TRANSIENT),
                    Error::Rejected(_) => (None, FAIL_TTL_PERMANENT),
                    _ => (None, FAIL_TTL_TRANSIENT),
                };
                self.failures.put(&key, status, ttl);
                Err(e)
            }
        }
    }

    async fn download(&self, url: &str) -> Result<Vec<u8>> {
        let _slot = self.downloads.acquire().await.expect("semaphore open");
        let resp = self.http.get(url).send().await?;
        if !resp.status().is_success() {
            return Err(Error::Status(resp.status().as_u16()));
        }
        let bytes = read_capped(resp, self.max_bytes, REMOTE_IMAGE_DEADLINE)
            .await
            .map_err(|e| match e {
                FetchError::TooLarge(_) => Error::Rejected(e.to_string()),
                e => e.into(),
            })?;
        if !is_image_magic(&bytes) {
            return Err(Error::Rejected("not a JPEG/PNG/WebP file".into()));
        }
        Ok(bytes)
    }
}

/// Largest local artwork file we will serve (it is read into memory whole).
const MAX_LOCAL_IMAGE_BYTES: u64 = 32 * 1024 * 1024;

fn denied(msg: &'static str) -> Error {
    Error::Io(std::io::Error::new(
        std::io::ErrorKind::PermissionDenied,
        msg,
    ))
}

/// Resolve a local artwork path and make sure it is safe to serve: after following
/// every symlink it must be a regular file under one of `roots` (also resolved),
/// no larger than [`MAX_LOCAL_IMAGE_BYTES`], and start with image magic bytes.
/// Returns the resolved path.
async fn confine_local(path: &Path, roots: &[PathBuf]) -> Result<PathBuf> {
    use tokio::io::AsyncReadExt;

    let real = tokio::fs::canonicalize(path).await?;
    let mut inside = false;
    for r in roots {
        if let Ok(r) = tokio::fs::canonicalize(r).await
            && real.starts_with(&r)
        {
            inside = true;
            break;
        }
    }
    if !inside {
        return Err(denied("local image outside the library roots"));
    }
    let mut f = tokio::fs::File::open(&real).await?;
    let meta = f.metadata().await?;
    if !meta.is_file() || meta.len() > MAX_LOCAL_IMAGE_BYTES {
        return Err(denied("local image is not a regular file of sane size"));
    }
    let mut head = [0u8; 12];
    let n = f.read(&mut head).await?;
    if !is_image_magic(&head[..n]) {
        return Err(denied("local image is not a JPEG/PNG/WebP file"));
    }
    Ok(real)
}

fn is_image_magic(h: &[u8]) -> bool {
    h.starts_with(&[0xFF, 0xD8, 0xFF])
        || h.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A])
        || (h.len() >= 12 && &h[..4] == b"RIFF" && &h[8..12] == b"WEBP")
}

/// The smallest size TMDB itself serves for `kind` that is at least `w` wide
/// (https://api.themoviedb.org/3/configuration). Logos keep the original: their alpha
/// and odd aspect ratios are resized here.
fn tmdb_size(kind: ImageKind, w: u32) -> Option<u32> {
    let sizes: &[u32] = match kind {
        ImageKind::Poster => &[92, 154, 185, 342, 500, 780],
        ImageKind::Backdrop => &[300, 780, 1280],
        ImageKind::Profile => &[185],
        ImageKind::Still => &[92, 185, 300],
        ImageKind::Logo => &[],
    };
    sizes.iter().copied().find(|s| *s >= w)
}

/// Filesystem-safe key for a source string.
/// Cache file name for a source. A TMDB path (`/abc.jpg`) is already safe and keeps its name.
/// Anything `sanitize` would change, local artwork in particular, gets a digest of the whole
/// source in front: `/m/a_b/poster.jpg` and `/m/a/b_poster.jpg` used to share one file (#128).
fn file_key(source: &str) -> String {
    let raw = source
        .strip_prefix("file://")
        .unwrap_or_else(|| source.trim_start_matches('/'));
    let clean = sanitize(raw);
    if !source.starts_with("file://") && clean == raw {
        return clean;
    }
    use sha2::{Digest, Sha256};
    let digest: String = Sha256::digest(source.as_bytes())[..12]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    // the end of the name (with its extension) stays readable; the length stays bounded
    let tail: String = {
        let chars: Vec<char> = clean.chars().collect();
        chars[chars.len().saturating_sub(48)..].iter().collect()
    };
    format!("{digest}-{tail}")
}

fn sanitize(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim_start_matches('.')
        .to_string()
}

/// Resize `src` to width `w` (Lanczos3; JPEG q85, or PNG with its alpha channel when `alpha`).
/// Returns the written size, or `None` (nothing written) when the source is not wider than `w`.
/// Decoding is bounded by [`MAX_DECODE_SIDE`] and [`MAX_DECODE_ALLOC`] (a small file can claim
/// huge dimensions).
fn resize_to(src: &Path, dst: &Path, w: u32, alpha: bool) -> Result<Option<u64>> {
    let mut reader = image::ImageReader::open(src)?.with_guessed_format()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_DECODE_SIDE);
    limits.max_image_height = Some(MAX_DECODE_SIDE);
    limits.max_alloc = Some(MAX_DECODE_ALLOC);
    reader.limits(limits);
    let img = reader.decode()?;
    if img.width() <= w {
        return Ok(None);
    }
    let h = ((img.height() as f64) * (w as f64) / (img.width() as f64))
        .round()
        .max(1.0) as u32;
    let resized = img.resize_exact(w, h, FilterType::Lanczos3);
    if let Some(d) = dst.parent() {
        std::fs::create_dir_all(d)?;
    }
    let mut name = dst.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{}.tmp", std::process::id()));
    let tmp = dst.with_file_name(name);
    {
        let f = std::io::BufWriter::new(std::fs::File::create(&tmp)?);
        if alpha {
            let rgba = resized.to_rgba8();
            PngEncoder::new(f).write_image(
                rgba.as_raw(),
                rgba.width(),
                rgba.height(),
                image::ExtendedColorType::Rgba8,
            )?;
        } else {
            let rgb = resized.to_rgb8();
            JpegEncoder::new_with_quality(f, JPEG_QUALITY).write_image(
                rgb.as_raw(),
                rgb.width(),
                rgb.height(),
                image::ExtendedColorType::Rgb8,
            )?;
        }
    }
    let size = std::fs::metadata(&tmp)?.len();
    std::fs::rename(&tmp, dst)?;
    Ok(Some(size))
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::{
        Mock, MockServer, ResponseTemplate,
        matchers::{method, path},
    };

    fn jpeg_bytes(w: u32, h: u32) -> Vec<u8> {
        let img = image::RgbImage::from_fn(w, h, |x, y| {
            image::Rgb([(x % 255) as u8, (y % 255) as u8, 90])
        });
        let mut buf = vec![];
        JpegEncoder::new_with_quality(&mut buf, 90)
            .write_image(img.as_raw(), w, h, image::ExtendedColorType::Rgb8)
            .unwrap();
        buf
    }

    #[test]
    fn cache_keys_dont_collide() {
        // these two sanitize to the same name
        let (a, b) = ("file:///m/a_b/poster.jpg", "file:///m/a/b_poster.jpg");
        assert_eq!(sanitize(&a[7..]), sanitize(&b[7..]));
        assert_ne!(file_key(a), file_key(b));
        assert!(file_key(a).ends_with("poster.jpg"));
        // TMDB paths keep their plain names, so existing cache entries stay valid
        assert_eq!(file_key("/abc123.jpg"), "abc123.jpg");
        assert_ne!(file_key("/a b.jpg"), file_key("/a_b.jpg"));
        assert!(file_key(&format!("file:///{}", "x".repeat(500))).len() < 80);
    }

    #[test]
    fn clamps() {
        assert_eq!(clamp_width(0), None);
        assert_eq!(clamp_width(100), Some(185));
        assert_eq!(clamp_width(342), Some(342));
        assert_eq!(clamp_width(1281), Some(1920));
        assert_eq!(clamp_width(1920), Some(1920));
        assert_eq!(clamp_width(1921), None);
    }

    #[tokio::test]
    async fn downloads_once_and_resizes() {
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/abc.jpg"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(jpeg_bytes(1000, 1500)))
            .expect(1)
            .mount(&s)
            .await;
        let dir = tempfile::tempdir().unwrap();
        let c = ImageCache::with_base_url(dir.path(), s.uri());
        let (a, b) = tokio::join!(
            c.get(ImageKind::Poster, "/abc.jpg", 300),
            c.get(ImageKind::Poster, "/abc.jpg", 300)
        );
        let (a, b) = (a.unwrap(), b.unwrap());
        assert_eq!(a, b);
        assert!(a.to_string_lossy().contains("w342"));
        let img = image::open(&a).unwrap();
        assert_eq!((img.width(), img.height()), (342, 513));
        let orig = c.get(ImageKind::Poster, "/abc.jpg", 0).await.unwrap();
        assert!(orig.to_string_lossy().contains("orig"));
        // wider than source → original
        let big = c.get(ImageKind::Poster, "/abc.jpg", 1280).await.unwrap();
        assert_eq!(big, orig);
    }

    #[tokio::test]
    async fn cold_tmdb_images_use_tmdbs_own_size_not_the_original() {
        // #497: a w342 poster comes from TMDB's /w342/, the original is never downloaded.
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/w342/p.jpg"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(jpeg_bytes(342, 513)))
            .expect(1)
            .mount(&s)
            .await;
        Mock::given(method("GET"))
            .and(path("/w780/b.jpg"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(jpeg_bytes(780, 439)))
            .expect(1)
            .mount(&s)
            .await;
        Mock::given(method("GET"))
            .and(path("/original/p.jpg"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(jpeg_bytes(2000, 3000)))
            .expect(0)
            .mount(&s)
            .await;
        let dir = tempfile::tempdir().unwrap();
        let c = ImageCache::with_base_url(dir.path(), format!("{}/original", s.uri()));
        let (a, b) = tokio::join!(
            c.get(ImageKind::Poster, "/p.jpg", 342),
            c.get(ImageKind::Poster, "/p.jpg", 300)
        );
        let (a, b) = (a.unwrap(), b.unwrap());
        assert_eq!(a, b, "both clamp to 342 and share one download");
        assert!(a.to_string_lossy().contains("tmdb-w342"));
        assert_eq!(image::open(&a).unwrap().width(), 342);
        // a backdrop at 500 comes from TMDB's w780 and is resized here
        let bd = c.get(ImageKind::Backdrop, "/b.jpg", 500).await.unwrap();
        assert!(bd.to_string_lossy().contains("w500"));
        assert_eq!(image::open(&bd).unwrap().width(), 500);
    }

    #[tokio::test]
    async fn sized_failure_or_cached_original_falls_back_to_the_original() {
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/w342/p.jpg"))
            .respond_with(ResponseTemplate::new(404))
            .expect(1)
            .mount(&s)
            .await;
        Mock::given(method("GET"))
            .and(path("/original/p.jpg"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(jpeg_bytes(1000, 1500)))
            .expect(1)
            .mount(&s)
            .await;
        // A cached original is used as it is: no sized download for it.
        Mock::given(method("GET"))
            .and(path("/w185/p.jpg"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(jpeg_bytes(185, 278)))
            .expect(0)
            .mount(&s)
            .await;
        let dir = tempfile::tempdir().unwrap();
        let c = ImageCache::with_base_url(dir.path(), format!("{}/original", s.uri()));
        let a = c.get(ImageKind::Poster, "/p.jpg", 342).await.unwrap();
        assert_eq!(image::open(&a).unwrap().width(), 342);
        let small = c.get(ImageKind::Poster, "/p.jpg", 185).await.unwrap();
        assert_eq!(image::open(&small).unwrap().width(), 185);
        // logos and widths TMDB doesn't have keep using the original
        assert_eq!(tmdb_size(ImageKind::Logo, 342), None);
        assert_eq!(tmdb_size(ImageKind::Poster, 1280), None);
        assert_eq!(tmdb_size(ImageKind::Profile, 92), Some(185));
    }

    #[tokio::test]
    async fn logos_stay_png_with_their_transparency() {
        // 1000×250, left half transparent
        let img = image::RgbaImage::from_fn(1000, 250, |x, _| {
            image::Rgba([200, 30, 30, if x < 500 { 0 } else { 255 }])
        });
        let mut png = vec![];
        PngEncoder::new(&mut png)
            .write_image(img.as_raw(), 1000, 250, image::ExtendedColorType::Rgba8)
            .unwrap();
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/logo.png"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(png))
            .expect(1)
            .mount(&s)
            .await;
        let dir = tempfile::tempdir().unwrap();
        let c = ImageCache::with_base_url(dir.path(), s.uri());
        let out = c.get(ImageKind::Logo, "/logo.png", 500).await.unwrap();
        assert_eq!(out.extension().and_then(|e| e.to_str()), Some("png"));
        assert!(out.to_string_lossy().contains("w500"));
        let got = image::open(&out).unwrap();
        assert!(got.color().has_alpha());
        let got = got.to_rgba8();
        assert_eq!(got.dimensions(), (500, 125));
        assert_eq!(got.get_pixel(10, 60)[3], 0);
        assert_eq!(got.get_pixel(490, 60)[3], 255);
    }

    #[tokio::test]
    async fn concurrent_fetches_collapse_into_one() {
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/slow.jpg"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_bytes(jpeg_bytes(400, 600))
                    .set_delay(Duration::from_millis(200)),
            )
            .expect(1)
            .mount(&s)
            .await;
        // a missing image: the failure is shared too, not retried by every waiter
        Mock::given(method("GET"))
            .and(path("/missing.jpg"))
            .respond_with(ResponseTemplate::new(404).set_delay(Duration::from_millis(100)))
            .expect(1)
            .mount(&s)
            .await;
        let dir = tempfile::tempdir().unwrap();
        let c = ImageCache::with_base_url(dir.path(), s.uri());
        let mut tasks = vec![];
        for i in 0..16u32 {
            let c = c.clone();
            tasks.push(tokio::spawn(async move {
                let w = [0, 185, 342][(i % 3) as usize];
                (
                    c.get(ImageKind::Poster, "/slow.jpg", w).await.is_ok(),
                    c.get(ImageKind::Poster, "/missing.jpg", w).await,
                )
            }));
        }
        for t in tasks {
            let (ok, missing) = t.await.unwrap();
            assert!(ok);
            assert!(matches!(missing, Err(Error::Status(404))));
        }
        assert_eq!(c.in_flight(), 0, "no lock entries left behind");
        // MockServer verifies `expect(1)` on drop
    }

    #[tokio::test]
    async fn distinct_downloads_share_a_global_cap() {
        use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        // a slow image host that records how many requests it holds at once
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (now, peak) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let body = Arc::new(jpeg_bytes(40, 60));
        let (n, p) = (now.clone(), peak.clone());
        tokio::spawn(async move {
            loop {
                let (mut sock, _) = listener.accept().await.unwrap();
                let (n, p, body) = (n.clone(), p.clone(), body.clone());
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let _ = sock.read(&mut buf).await;
                    p.fetch_max(n.fetch_add(1, SeqCst) + 1, SeqCst);
                    tokio::time::sleep(Duration::from_millis(150)).await;
                    n.fetch_sub(1, SeqCst);
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = sock.write_all(head.as_bytes()).await;
                    let _ = sock.write_all(&body).await;
                });
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let c = ImageCache::with_base_url(dir.path(), base);
        let tasks: Vec<_> = (0..40)
            .map(|i| {
                let c = c.clone();
                tokio::spawn(
                    async move { c.get(ImageKind::Poster, &format!("/p{i}.jpg"), 0).await },
                )
            })
            .collect();
        for t in tasks {
            assert!(t.await.unwrap().is_ok());
        }
        let peak = peak.load(SeqCst);
        assert!(
            (2..=MAX_CONCURRENT_DOWNLOADS).contains(&peak),
            "{peak} downloads at once"
        );
    }

    #[tokio::test]
    async fn oversized_and_non_image_originals_are_refused() {
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/huge.jpg"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![0xFF; 64 * 1024]))
            .expect(1)
            .mount(&s)
            .await;
        Mock::given(method("GET"))
            .and(path("/page.jpg"))
            .respond_with(ResponseTemplate::new(200).set_body_string("<html>nope</html>"))
            .expect(1)
            .mount(&s)
            .await;
        let dir = tempfile::tempdir().unwrap();
        let c = ImageCache::with_base_url(dir.path(), s.uri()).with_max_download(16 * 1024);
        for p in ["/huge.jpg", "/page.jpg"] {
            // asked twice: the second answer comes from the failure memory
            for _ in 0..2 {
                assert!(matches!(
                    c.get(ImageKind::Poster, p, 0).await,
                    Err(Error::Rejected(_))
                ));
            }
        }
        let orig = dir.path().join("images").join("orig").join("poster");
        let left = std::fs::read_dir(&orig).map(|d| d.count()).unwrap_or(0);
        assert_eq!(left, 0, "nothing written for refused downloads");
    }

    #[tokio::test]
    async fn billboard_width_is_resized_not_the_original() {
        // #416: a TMDB backdrop wider than 1920 comes back at 1920, not as the original
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/wide.jpg"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(jpeg_bytes(2400, 1350)))
            .expect(1)
            .mount(&s)
            .await;
        let dir = tempfile::tempdir().unwrap();
        let c = ImageCache::with_base_url(dir.path(), s.uri());
        let out = c.get(ImageKind::Backdrop, "/wide.jpg", 1776).await.unwrap();
        assert!(out.to_string_lossy().contains("w1920"), "{out:?}");
        let img = image::open(&out).unwrap();
        assert_eq!((img.width(), img.height()), (1920, 1080));
        // the resized copy lives in the cache directory, under the same disk budget
        let orig = std::fs::metadata(dir.path().join("images/orig/backdrop/wide.jpg")).unwrap();
        let resized = std::fs::metadata(&out).unwrap();
        let stats = c.budget().enforce().await;
        assert_eq!((stats.files, stats.bytes), (2, orig.len() + resized.len()));
    }

    #[tokio::test]
    async fn cache_stays_under_its_disk_budget() {
        let s = MockServer::start().await;
        let img = jpeg_bytes(300, 450);
        let size = img.len() as u64;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(img))
            .mount(&s)
            .await;
        let dir = tempfile::tempdir().unwrap();
        let budget = size * 5;
        let c = ImageCache::with_base_url(dir.path(), s.uri()).with_budget(budget, 1000);
        // make the budget delete without waiting for the default grace period
        let c = ImageCache {
            budget: Arc::new(
                DiskBudget::new(vec![dir.path().join("images")], budget, 1000)
                    .with_grace(Duration::ZERO),
            ),
            ..c
        };
        for i in 0..20 {
            c.get(ImageKind::Poster, &format!("/p{i}.jpg"), 0)
                .await
                .unwrap();
        }
        let mut used = 0;
        let mut n = 0;
        for e in walkdir(&dir.path().join("images")) {
            used += std::fs::metadata(&e).unwrap().len();
            n += 1;
        }
        assert!(used <= budget, "cache uses {used} > budget {budget}");
        assert!((1..=5).contains(&n), "{n} files kept");
        // the newest download is still there
        assert!(dir.path().join("images/orig/poster/p19.jpg").exists());
    }

    fn walkdir(d: &Path) -> Vec<PathBuf> {
        let mut out = vec![];
        for e in std::fs::read_dir(d).into_iter().flatten().flatten() {
            let p = e.path();
            if p.is_dir() {
                out.extend(walkdir(&p));
            } else {
                out.push(p);
            }
        }
        out
    }

    #[test]
    fn decoder_refuses_absurd_dimensions() {
        // a valid PNG header that claims 100000 x 100000 pixels
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("bomb.png");
        let mut png = Vec::new();
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(&[0u8; 3], 1, 1, image::ExtendedColorType::Rgb8)
            .unwrap();
        // patch width/height in the IHDR chunk (bytes 16..24) and fix its CRC
        png[16..20].copy_from_slice(&100_000u32.to_be_bytes());
        png[20..24].copy_from_slice(&100_000u32.to_be_bytes());
        let crc = crc32(&png[12..29]);
        png[29..33].copy_from_slice(&crc.to_be_bytes());
        std::fs::write(&src, &png).unwrap();
        let r = resize_to(&src, &dir.path().join("out.jpg"), 185, false);
        assert!(
            matches!(r, Err(Error::Image(image::ImageError::Limits(_)))),
            "{r:?}"
        );
    }

    fn crc32(data: &[u8]) -> u32 {
        let mut c = 0xFFFF_FFFFu32;
        for &b in data {
            c ^= u32::from(b);
            for _ in 0..8 {
                c = if c & 1 != 0 {
                    (c >> 1) ^ 0xEDB8_8320
                } else {
                    c >> 1
                };
            }
        }
        !c
    }

    #[tokio::test]
    async fn local_files_resize() {
        let dir = tempfile::tempdir().unwrap();
        let lib = dir.path().join("lib");
        std::fs::create_dir_all(&lib).unwrap();
        let f = lib.join("poster.jpg");
        std::fs::write(&f, jpeg_bytes(600, 900)).unwrap();
        let c = ImageCache::with_base_url(dir.path(), "http://127.0.0.1:1");
        let out = c
            .get_in(
                ImageKind::Poster,
                &format!("file://{}", f.display()),
                185,
                std::slice::from_ref(&lib),
            )
            .await
            .unwrap();
        assert_eq!(image::open(out).unwrap().width(), 185);
        // Original (w=0) is served too, as the resolved path.
        let orig = c
            .get_in(
                ImageKind::Poster,
                &format!("file://{}", f.display()),
                0,
                &[lib],
            )
            .await
            .unwrap();
        assert_eq!(orig, std::fs::canonicalize(&f).unwrap());
    }

    fn is_denied(r: Result<PathBuf>) -> bool {
        matches!(r, Err(Error::Io(e)) if e.kind() == std::io::ErrorKind::PermissionDenied)
    }

    #[tokio::test]
    async fn local_art_is_confined_to_library_roots() {
        let dir = tempfile::tempdir().unwrap();
        let lib = dir.path().join("lib");
        let secret = dir.path().join("data");
        std::fs::create_dir_all(&lib).unwrap();
        std::fs::create_dir_all(&secret).unwrap();
        std::fs::write(secret.join("signing.key"), b"super secret key material").unwrap();
        std::fs::write(secret.join("other.jpg"), jpeg_bytes(50, 50)).unwrap();
        std::fs::write(lib.join("real.jpg"), jpeg_bytes(50, 50)).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(secret.join("signing.key"), lib.join("poster.jpg")).unwrap();
            symlink(secret.join("other.jpg"), lib.join("folder.jpg")).unwrap();
            symlink(&lib, secret.join("alias")).unwrap();
        }
        let c = ImageCache::with_base_url(dir.path(), "http://127.0.0.1:1");
        let roots = [lib.clone()];
        let url = |p: &Path| format!("file://{}", p.display());

        // Plain file under the root works.
        assert!(
            c.get_in(ImageKind::Poster, &url(&lib.join("real.jpg")), 0, &roots)
                .await
                .is_ok()
        );
        #[cfg(unix)]
        {
            // Symlink to a non-image outside the roots: denied, for raw and resized.
            for w in [0, 185] {
                assert!(is_denied(
                    c.get_in(ImageKind::Poster, &url(&lib.join("poster.jpg")), w, &roots)
                        .await
                ));
            }
            // Symlink to a real image outside the roots: denied too.
            assert!(is_denied(
                c.get_in(ImageKind::Poster, &url(&lib.join("folder.jpg")), 0, &roots)
                    .await
            ));
            // `..` traversal out of the root: denied.
            let sneaky = format!("{}/../data/other.jpg", lib.display());
            assert!(is_denied(
                c.get_in(ImageKind::Poster, &format!("file://{sneaky}"), 0, &roots)
                    .await
            ));
        }
        // Absolute path elsewhere, and no roots at all: denied.
        assert!(is_denied(
            c.get_in(
                ImageKind::Poster,
                &url(&secret.join("other.jpg")),
                0,
                &roots
            )
            .await
        ));
        assert!(is_denied(
            c.get(ImageKind::Poster, &url(&lib.join("real.jpg")), 0)
                .await
        ));
    }

    #[tokio::test]
    async fn local_art_must_look_like_an_image() {
        let dir = tempfile::tempdir().unwrap();
        let lib = dir.path().join("lib");
        std::fs::create_dir_all(&lib).unwrap();
        let fake = lib.join("poster.jpg");
        std::fs::write(&fake, b"not an image at all, just text").unwrap();
        let c = ImageCache::with_base_url(dir.path(), "http://127.0.0.1:1");
        assert!(is_denied(
            c.get_in(
                ImageKind::Poster,
                &format!("file://{}", fake.display()),
                0,
                &[lib]
            )
            .await
        ));
    }

    #[test]
    fn magic_bytes() {
        assert!(is_image_magic(&[0xFF, 0xD8, 0xFF, 0xE0, 0, 0]));
        assert!(is_image_magic(b"\x89PNG\r\n\x1a\n\0\0\0\0"));
        assert!(is_image_magic(b"RIFF\x00\x00\x00\x00WEBPVP8 "));
        assert!(!is_image_magic(b"RIFF\x00\x00\x00\x00WAVEfmt "));
        assert!(!is_image_magic(b"GIF89a"));
        assert!(!is_image_magic(b""));
    }
}
