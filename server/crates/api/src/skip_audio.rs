//! Low-resolution spectral fingerprints of the first/last part of an episode.

use std::{process::Stdio, time::Duration};

use tokio::process::Command;

const RATE: usize = 4000;
const FRAME: usize = RATE / 4;
pub const HZ: usize = RATE / FRAME;
const BANDS: [f64; 16] = [
    100., 125., 160., 200., 250., 315., 400., 500., 630., 790., 990., 1140., 1300., 1480., 1680.,
    1880.,
];

#[derive(Copy, Clone)]
pub struct Frame {
    anchor: u8,
    shape: u16,
}

/// A normalised shape and index of the two strongest bands. Use several bins per band to
/// avoid mistaking compression noise or a small shift in pitch for a different theme.
fn fingerprint(pcm: &[u8]) -> Vec<Option<Frame>> {
    let coefficients = BANDS.map(|f| {
        [0.94, 1., 1.06].map(|r| (std::f64::consts::TAU * f * r / RATE as f64).cos() * 2.)
    });
    let window = std::array::from_fn::<_, FRAME, _>(|i| {
        0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / FRAME as f64).cos()
    });
    pcm.as_chunks::<{ FRAME * 2 }>()
        .0
        .iter()
        .map(|frame| {
            let samples: Vec<_> = frame
                .as_chunks::<2>()
                .0
                .iter()
                .zip(&window)
                .map(|(b, w)| f64::from(i16::from_le_bytes([b[0], b[1]])) * w)
                .collect();
            if samples.iter().map(|x| x * x).sum::<f64>() < FRAME as f64 * 64. {
                return None;
            }
            let energy = coefficients.map(|band| {
                band.iter()
                    .map(|&c| {
                        let (mut prev, mut older) = (0., 0.);
                        for &x in &samples {
                            (prev, older) = (x + c * prev - older, prev);
                        }
                        prev * prev + older * older - c * prev * older
                    })
                    .sum::<f64>()
            });
            let mut rank = std::array::from_fn::<_, 16, _>(|i| i);
            rank.sort_unstable_by(|&a, &b| energy[b].total_cmp(&energy[a]));
            let shape = rank[..6].iter().fold(0, |bits, &i| bits | (1 << i));
            let (a, b) = (rank[0].min(rank[1]), rank[0].max(rank[1]));
            Some(Frame {
                anchor: (16 * a + b) as u8,
                shape,
            })
        })
        .collect()
}

pub async fn decode(
    ffmpeg: &str,
    path: &str,
    start: f64,
    length: f64,
) -> Option<Vec<Option<Frame>>> {
    #[cfg(unix)]
    let mut cmd = {
        let mut cmd = Command::new("nice");
        cmd.args(["-n", "15"]).arg(ffmpeg);
        cmd
    };
    #[cfg(not(unix))]
    let mut cmd = Command::new(ffmpeg);
    cmd.args([
        "-nostdin",
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-threads",
        "1",
        "-ss",
        &start.to_string(),
        "-i",
        path,
        "-t",
        &length.to_string(),
        "-map",
        "0:a:0",
        "-vn",
        "-sn",
        "-dn",
        "-ac",
        "1",
        "-ar",
        "4000",
        "-f",
        "s16le",
        "pipe:1",
    ])
    .stderr(Stdio::null())
    .kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(90), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    tokio::task::spawn_blocking(move || fingerprint(&output.stdout))
        .await
        .ok()
}

#[derive(Clone, Copy, Debug)]
pub struct Match {
    pub a: usize,
    pub b: usize,
    pub len: usize,
    pub confidence: f64,
}

/// Vote on time shifts with sparse spectral anchors, then verify the strongest shifts frame
/// by frame. Bound the vote count for stationary or repetitive audio and reject runs with
/// little spectral variety. Two bad frames bridge edits, voiceover and quantisation noise.
pub fn longest(a: &[Option<Frame>], b: &[Option<Frame>], max_s: usize) -> Option<Match> {
    if a.len().min(b.len()) < 12 * HZ {
        return None;
    }
    let mut anchors = [const { Vec::new() }; 256];
    for (i, frame) in b.iter().enumerate() {
        if let Some(frame) = frame {
            anchors[usize::from(frame.anchor)].push(i);
        }
    }
    let mut votes = vec![0_u32; a.len() + b.len()];
    for (i, frame) in a.iter().enumerate().step_by(2) {
        if let Some(frame) = frame {
            let hits = &anchors[usize::from(frame.anchor)];
            if hits.len() <= 120 {
                for &j in hits {
                    votes[a.len() - i + j] += 1;
                }
            }
        }
    }
    let mut shifts: Vec<_> = votes
        .into_iter()
        .enumerate()
        .filter(|&(_, v)| v >= 6)
        .collect();
    shifts.sort_unstable_by_key(|&(i, v)| (std::cmp::Reverse(v), i));
    shifts
        .into_iter()
        .take(24)
        .filter_map(|(i, _)| {
            let (x, y) = (a.len().saturating_sub(i), i.saturating_sub(a.len()));
            let mut best = None;
            let (mut start, mut good, mut gap) = (0, 0, 0);
            let mut seen = [false; 256];
            for (k, (left, right)) in a[x..].iter().zip(&b[y..]).enumerate() {
                if let (Some(left), Some(right)) = (left, right)
                    && left.anchor == right.anchor
                    && (left.shape ^ right.shape).count_ones() <= 4
                {
                    if good == 0 {
                        start = k;
                    }
                    good += 1;
                    gap = 0;
                    seen[usize::from(left.anchor)] = true;
                    continue;
                }
                gap += 1;
                if gap == 3 && good > 0 {
                    consider(
                        &mut best,
                        a,
                        x + start,
                        y + start,
                        k + 1 - gap - start,
                        good,
                        &seen,
                        max_s,
                    );
                    good = 0;
                    seen.fill(false);
                }
            }
            let end = (a.len() - x).min(b.len() - y).saturating_sub(gap);
            consider(
                &mut best,
                a,
                x + start,
                y + start,
                end.saturating_sub(start),
                good,
                &seen,
                max_s,
            );
            best
        })
        .max_by_key(|m| m.len)
}

/// Frames that sound the same: hum, a held chord or room tone.
fn steady(x: Option<Frame>, y: Option<Frame>) -> bool {
    matches!((x, y), (Some(x), Some(y)) if x.anchor == y.anchor && (x.shape ^ y.shape).count_ones() <= 2)
}

/// Frames of an unchanging sound at index `at`, scanning forwards or backwards.
fn steady_run(frames: &[Option<Frame>], at: usize, forwards: bool, limit: usize) -> usize {
    (1..limit)
        .take_while(|&n| {
            let (i, j) = if forwards { (at, at + n) } else { (at, at - n) };
            steady(frames[i], frames[j])
        })
        .count()
        + 1
}

/// Accept the run if it's long, consistent and varied enough. Unchanging sound at either
/// end (0.75 s or more) also matches unrelated audio, so it is trimmed off first.
#[allow(clippy::too_many_arguments)]
fn consider(
    best: &mut Option<Match>,
    frames: &[Option<Frame>],
    a: usize,
    b: usize,
    len: usize,
    good: usize,
    seen: &[bool],
    max_s: usize,
) {
    const STEADY: usize = 3;
    let (mut start, mut end) = (a, a + len);
    while end > start {
        let run = steady_run(frames, start, true, end - start);
        if run < STEADY {
            break;
        }
        start += run;
    }
    while end > start {
        let run = steady_run(frames, end - 1, false, end - start);
        if run < STEADY {
            break;
        }
        end -= run;
    }
    let (b, len, good) = (
        b + start - a,
        end - start,
        good.saturating_sub(len - (end - start)),
    );
    if (12 * HZ..=max_s * HZ).contains(&len)
        && good * 5 >= len * 4
        && best.is_none_or(|m| m.len < len)
        && seen.iter().filter(|&&v| v).take(6).count() == 6
    {
        *best = Some(Match {
            a: start,
            b,
            len,
            confidence: (good as f64 / len as f64) * 0.9,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Deterministic pseudo-random frames, so unrelated audio rarely lines up.
    fn noise(seed: u32, len: usize) -> Vec<Option<Frame>> {
        let mut x = seed.wrapping_mul(2_654_435_761).max(1);
        (0..len)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                Some(Frame {
                    anchor: (x & 0xff) as u8,
                    shape: (x >> 8) as u16,
                })
            })
            .collect()
    }

    #[test]
    fn finds_a_shared_segment_at_different_offsets() {
        let theme = noise(7, 40 * HZ);
        let mut a = noise(1, 15 * HZ);
        a.extend(&theme);
        a.extend(noise(2, 30 * HZ));
        let mut b = noise(3, 50 * HZ);
        b.extend(&theme);
        b.extend(noise(4, 10 * HZ));
        let m = longest(&a, &b, 180).expect("shared theme");
        assert_eq!((m.a, m.b), (15 * HZ, 50 * HZ), "{m:?}");
        assert!(m.len.abs_diff(40 * HZ) <= 1, "{m:?}");
        assert!(m.confidence > 0.8, "{m:?}");
    }

    #[test]
    fn bridges_short_damage_inside_the_segment() {
        let theme = noise(7, 30 * HZ);
        let mut a = noise(1, 10 * HZ);
        a.extend(&theme);
        let mut b = noise(3, 20 * HZ);
        let mut damaged = theme.clone();
        // A voiceover hides two frames in the middle of one copy.
        damaged[60] = None;
        damaged[61] = None;
        b.extend(damaged);
        let m = longest(&a, &b, 180).expect("shared theme");
        assert!(m.len.abs_diff(30 * HZ) <= 1, "{m:?}");
    }

    #[test]
    fn rejects_unrelated_short_or_monotonous_audio() {
        assert!(longest(&noise(1, 120 * HZ), &noise(2, 120 * HZ), 180).is_none());
        // Shared but shorter than 12 s.
        let theme = noise(7, 8 * HZ);
        let (mut a, mut b) = (noise(1, 30 * HZ), noise(2, 30 * HZ));
        a.extend(&theme);
        b.extend(&theme);
        assert!(longest(&a, &b, 180).is_none());
        // A steady tone matches itself everywhere but has no spectral variety.
        let tone = vec![
            Some(Frame {
                anchor: 3,
                shape: 0b111111
            });
            60 * HZ
        ];
        assert!(longest(&tone, &tone, 180).is_none());
        // Longer than the allowed maximum.
        let long = noise(9, 100 * HZ);
        assert!(longest(&long, &long, 60).is_none());
    }

    #[test]
    fn trims_steady_sound_that_both_copies_share() {
        let hum = vec![
            Some(Frame {
                anchor: 9,
                shape: 0b1010_1010
            });
            20 * HZ
        ];
        let theme = noise(7, 20 * HZ);
        let mut a = noise(1, 10 * HZ);
        a.extend(&theme);
        a.extend(&hum);
        let mut b = noise(3, 5 * HZ);
        b.extend(&theme);
        b.extend(&hum);
        let m = longest(&a, &b, 180).expect("shared theme");
        assert_eq!((m.a, m.b, m.len), (10 * HZ, 5 * HZ, 20 * HZ), "{m:?}");
    }
}
