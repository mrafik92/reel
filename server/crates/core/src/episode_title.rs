//! Episode titles for IPTV series (#444).
//!
//! Providers usually name an episode after its file (`Shogun.2024.S01E01`,
//! `From S01 E01`, `The.Lord.Of.The.Rings.The.Rings.Of.Power.S02E04.4K`). Such a title is never
//! shown: the episode gets TMDB's name, else the real name the provider put after the episode
//! code (`S01E03 - The Tomorrow Man`), else the provider's title when it has no code at all and
//! isn't a file name, else "Episode N".

/// The title to show for an episode: TMDB's name (unless it is TMDB's own "Episode N"
/// placeholder), else the provider's real name ([`provider_name`]), else "Episode N".
pub fn display(tmdb_name: Option<&str>, provider_title: &str, episode_no: i64) -> String {
    if let Some(name) = tmdb_name.map(str::trim).filter(|n| !n.is_empty())
        && !is_placeholder(name)
    {
        return name.to_string();
    }
    if let Some(name) = provider_name(provider_title) {
        return name;
    }
    let no = if episode_no > 0 {
        Some(episode_no)
    } else {
        find_code(provider_title).and_then(|c| c.episode)
    };
    match no {
        Some(n) => format!("Episode {n}"),
        None => "Episode".to_string(),
    }
}

/// `Episode 3`, `Episode #3`, `Ep. 3`: what TMDB (and some providers) write when nobody has
/// named the episode in that language.
pub fn is_placeholder(name: &str) -> bool {
    let lower = name.trim().to_lowercase();
    let rest = ["episode", "ep.", "ep"]
        .iter()
        .find_map(|p| lower.strip_prefix(p));
    rest.is_some_and(|r| {
        let r = r.trim().trim_start_matches('#').trim();
        !r.is_empty() && r.bytes().all(|b| b.is_ascii_digit())
    })
}

/// The real name in a provider's episode title, or `None` when the title is file-style.
///
/// - With an episode code (`S01E01`, `S01 E01`, `S01.E46`, `1x01`): the text after the code
///   without release tags (`4K`, `1080p`, `WEB-DL`, `x265`, a year in a file name); `None` when
///   nothing is left. Text before the code is the series' name and never counts.
/// - Without one: `None` for a file name (no spaces and dot-separated words, or a video file
///   extension) and for bare numbers; otherwise the title as sent, whatever its script.
pub fn provider_name(title: &str) -> Option<String> {
    let title = title.trim();
    if title.is_empty() {
        return None;
    }
    let Some(code) = find_code(title) else {
        if is_file_name(title) || title.chars().all(|c| c.is_ascii_digit() || c == ' ') {
            return None;
        }
        return Some(title.to_string());
    };
    name_after(&title[code.end..])
}

/// An episode code found in a title: where it ends and the episode number it carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Code {
    end: usize,
    episode: Option<i64>,
}

const SEPARATORS: [char; 8] = [' ', '.', '_', '-', ':', '|', '–', '—'];

/// The first `S<n>[sep]E<n>` / `S<n>[sep]EP<n>` / `<n>x<n>` in `s`, at word boundaries.
fn find_code(s: &str) -> Option<Code> {
    let b = s.as_bytes();
    let starts_word = |i: usize| {
        i == 0
            || !s[..i]
                .chars()
                .next_back()
                .is_some_and(char::is_alphanumeric)
    };
    let ends_word = |i: usize| s[i..].chars().next().is_none_or(|c| !c.is_alphanumeric());
    let digits = |from: usize| {
        let n = b[from..].iter().take_while(|c| c.is_ascii_digit()).count();
        (n > 0 && n <= 4).then_some(from + n)
    };
    for (i, _) in s.char_indices() {
        if !starts_word(i) {
            continue;
        }
        // S01E01, S01 E01, S01.E46, S1-E2, S01EP05
        if matches!(b[i], b'S' | b's')
            && let Some(after_s) = digits(i + 1)
        {
            let mut j = after_s;
            while j < b.len() && matches!(b[j], b' ' | b'.' | b'_' | b'-') {
                j += 1;
            }
            if j < b.len() && matches!(b[j], b'E' | b'e') {
                let mut k = j + 1;
                if k < b.len() && matches!(b[k], b'P' | b'p') {
                    k += 1;
                }
                if let Some(end) = digits(k)
                    && ends_word(end)
                {
                    return Some(Code {
                        end,
                        episode: s[k..end].parse().ok(),
                    });
                }
            }
        }
        // 1x01
        if b[i].is_ascii_digit()
            && let Some(after_season) = digits(i)
            && after_season - i <= 2
            && after_season < b.len()
            && matches!(b[after_season], b'x' | b'X')
            && let Some(end) = digits(after_season + 1)
            && ends_word(end)
        {
            return Some(Code {
                end,
                episode: s[after_season + 1..end].parse().ok(),
            });
        }
    }
    None
}

/// No spaces, and two or more dots between words (`Shogun.2024.Episode.1`), or a video file
/// extension.
fn is_file_name(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    if [".mkv", ".mp4", ".avi", ".ts", ".m4v", ".mov"]
        .iter()
        .any(|e| lower.ends_with(e))
    {
        return true;
    }
    !s.contains(' ') && s.split('.').filter(|p| !p.is_empty()).count() >= 3
}

/// A release or quality tag a file name carries after the episode code.
fn is_technical(token: &str) -> bool {
    let t = token
        .trim_matches(|c: char| matches!(c, '[' | ']' | '(' | ')'))
        .to_ascii_lowercase();
    if t.is_empty() {
        return true;
    }
    const TAGS: &[&str] = &[
        "4k", "uhd", "2160p", "1080p", "1080i", "720p", "576p", "480p", "hd", "fhd", "sd", "hevc",
        "h264", "h265", "x264", "x265", "avc", "av1", "10bit", "8bit", "hdr", "hdr10", "hdr10+",
        "dv", "dovi", "web", "webrip", "web-dl", "webdl", "bluray", "blu-ray", "brrip", "bdrip",
        "hdtv", "dvdrip", "aac", "ac3", "eac3", "ddp", "ddp5", "dd5", "atmos", "multi", "vostfr",
        "vost", "subbed", "dubbed", "proper", "repack", "internal", "amzn", "nf", "dsnp", "hmax",
        "atvp", "mkv", "mp4", "avi",
    ];
    TAGS.contains(&t.as_str()) || (t.contains('-') && t.split('-').all(|p| TAGS.contains(&p)))
}

/// A year or an upper-case language code: a tag only inside a file name, a word in a title.
fn is_soft_tag(token: &str) -> bool {
    let t = token.trim_matches(|c: char| matches!(c, '[' | ']' | '(' | ')'));
    (t.len() == 4 && t.parse::<i32>().is_ok_and(|y| (1888..=2100).contains(&y)))
        || ((2..=3).contains(&t.len())
            && t.bytes().all(|b| b.is_ascii_uppercase())
            && matches!(
                t,
                "EN" | "ENG"
                    | "AR"
                    | "ARA"
                    | "FR"
                    | "VF"
                    | "ES"
                    | "DE"
                    | "IT"
                    | "TR"
                    | "RU"
                    | "PT"
                    | "NL"
                    | "HI"
                    | "JP"
                    | "KO"
            ))
        || t.bytes().all(|b| b.is_ascii_digit())
}

/// The name after an episode code: separators trimmed, trailing release tags dropped.
fn name_after(rest: &str) -> Option<String> {
    let rest = rest.trim_matches(|c: char| SEPARATORS.contains(&c) || c.is_whitespace());
    if rest.is_empty() {
        return None;
    }
    // A file name keeps going with dots (`.4K`, `.The.Name.1080p`); a title has spaces.
    let file_like = !rest.contains(' ');
    // (start, end) of each word, split on spaces, dots and underscores
    let mut tokens: Vec<(usize, usize)> = vec![];
    let mut start = None;
    for (i, c) in rest
        .char_indices()
        .chain(std::iter::once((rest.len(), ' ')))
    {
        let split = c == ' ' || c == '.' || c == '_';
        match (split, start) {
            (true, Some(s)) => {
                tokens.push((s, i));
                start = None;
            }
            (false, None) => start = Some(i),
            _ => {}
        }
    }
    let word = |&(a, b): &(usize, usize)| &rest[a..b];
    let tag = |t: &str| is_technical(t) || (file_like && is_soft_tag(t));
    let keep = tokens.len() - tokens.iter().rev().take_while(|t| tag(word(t))).count();
    let words = &tokens[..keep];
    if words.is_empty() || words.iter().any(|t| is_technical(word(t))) {
        return None;
    }
    let name = if file_like {
        words.iter().map(word).collect::<Vec<_>>().join(" ")
    } else {
        // the original text up to the last kept word, so punctuation inside the name stays
        rest[..words[keep - 1].1]
            .trim_end_matches(|c: char| SEPARATORS.contains(&c) || c.is_whitespace())
            .to_string()
    };
    (!name.is_empty() && !name.chars().all(|c| c.is_ascii_digit())).then_some(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_file_style_titles_never_show() {
        // every sample from the live database (2026-12-02)
        for t in [
            "Shogun.2024.S01E01",
            "Black.Mirror.S01E01",
            "From S01 E01",
            "Son Of A Critch S05E01",
            "The.Lord.Of.The.Rings.The.Rings.Of.Power.S02E04.4K",
            "Ihtimal.Hob.S01.E46",
            "AL HAJJAJ S01E34",
            "Tensei Shitara Slime Datta Ken OVA S03E01",
            "The Perfect Lie 2026.S01E05",
        ] {
            assert_eq!(provider_name(t), None, "{t}");
        }
    }

    #[test]
    fn more_file_shapes() {
        for t in [
            "Show.S02E04.1080p.WEB-DL.x265",
            "show s1e2",
            "Show S01EP05 [4K]",
            "Show 1x05",
            "Shogun.2024.Episode.1",
            "Episode 05.mkv",
            "05",
            "",
            "   ",
        ] {
            assert_eq!(provider_name(t), None, "{t:?}");
        }
    }

    #[test]
    fn real_names_are_kept() {
        assert_eq!(
            provider_name("S01E03 - The Tomorrow Man").as_deref(),
            Some("The Tomorrow Man")
        );
        assert_eq!(
            provider_name("Shogun S01E01: Anjin").as_deref(),
            Some("Anjin")
        );
        assert_eq!(
            provider_name("Show.S01E03.The.Tomorrow.Man.1080p").as_deref(),
            Some("The Tomorrow Man")
        );
        assert_eq!(
            provider_name("S02E01 - Mr. Robot, Part 2 (HD)").as_deref(),
            Some("Mr. Robot, Part 2")
        );
        // a year or a short upper-case word in a real title is part of it
        assert_eq!(
            provider_name("S01E02 - Back to 1984").as_deref(),
            Some("Back to 1984")
        );
        assert_eq!(provider_name("Pilot").as_deref(), Some("Pilot"));
        assert_eq!(
            provider_name("The Long Night").as_deref(),
            Some("The Long Night")
        );
        // other scripts stay as sent
        assert_eq!(provider_name("الحلقة 46").as_deref(), Some("الحلقة 46"));
        assert_eq!(provider_name("S01E02 - 按針").as_deref(), Some("按針"));
        // "S" inside a word is not a code
        assert_eq!(
            provider_name("Seasons Eve 2").as_deref(),
            Some("Seasons Eve 2")
        );
    }

    #[test]
    fn display_order() {
        // TMDB's name first
        assert_eq!(display(Some("Anjin"), "Shogun.2024.S01E01", 1), "Anjin");
        // TMDB's placeholder loses to a real provider name, which loses to nothing else
        assert_eq!(display(Some("Episode 46"), "الحلقة 46", 46), "الحلقة 46");
        assert_eq!(
            display(Some("Episode 46"), "Ihtimal.Hob.S01.E46", 46),
            "Episode 46"
        );
        assert_eq!(
            display(Some("  "), "S01E03 - The Tomorrow Man", 3),
            "The Tomorrow Man"
        );
        assert_eq!(display(None, "Black.Mirror.S01E01", 1), "Episode 1");
        // no number from the provider: the one in the code
        assert_eq!(display(None, "Black.Mirror.S01E07", 0), "Episode 7");
        assert_eq!(display(None, "05", 0), "Episode");
    }

    #[test]
    fn placeholders() {
        assert!(is_placeholder("Episode 3"));
        assert!(is_placeholder("episode #12"));
        assert!(is_placeholder("Ep. 4"));
        assert!(!is_placeholder("Episode"));
        assert!(!is_placeholder("Episode One"));
        assert!(!is_placeholder("Epilogue 2"));
    }
}
