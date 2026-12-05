//! When a movie or episode counts as watched (#460).
//!
//! Watched means the viewer reached the end credits, or at most [`LAST_S`] seconds are left.
//! The old rule (90% of the length) marked a 45-minute episode watched with 4½ minutes of story
//! left, so Continue watching moved on to the next episode too early. Short files keep 90%:
//! a minute is most of a 3-minute extra.

/// Seconds before the end that count as finished when the credits aren't known.
pub const LAST_S: f64 = 60.0;

/// Files shorter than this keep the 90% rule.
const SHORT_S: f64 = 600.0;

/// Whether `pos` (seconds) in something `duration_s` long is watched. `credits_s` is where the
/// end credits start, when a credits marker is known.
pub fn finished(pos: f64, duration_s: Option<f64>, credits_s: Option<f64>) -> bool {
    let Some(d) = duration_s.filter(|d| *d > 0.0) else {
        return false;
    };
    let end = if d < SHORT_S { d * 0.9 } else { d - LAST_S };
    // A credits marker only counts in the second half: an early "credits" range is an opening.
    let credits = credits_s.filter(|c| *c >= d * 0.5 && *c < d);
    pos >= end || credits.is_some_and(|c| pos >= c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn last_minute_of_a_long_file() {
        let d = Some(45.0 * 60.0);
        assert!(!finished(40.5 * 60.0, d, None), "90% is no longer enough");
        assert!(!finished(2639.0, d, None));
        assert!(finished(2640.0, d, None));
        assert!(finished(2700.0, d, None));
    }

    #[test]
    fn inside_the_credits() {
        let d = Some(2700.0);
        assert!(!finished(2519.0, d, Some(2520.0)));
        assert!(finished(2520.0, d, Some(2520.0)));
        // Credits early in the file (an opening) don't count.
        assert!(!finished(200.0, d, Some(100.0)));
        // A marker past the end is ignored.
        assert!(!finished(2600.0, d, Some(2800.0)));
    }

    #[test]
    fn short_files_and_unknown_length() {
        assert!(!finished(150.0, Some(180.0), None));
        assert!(finished(162.0, Some(180.0), None));
        assert!(!finished(1e9, None, None));
        assert!(!finished(10.0, Some(0.0), None));
    }
}
