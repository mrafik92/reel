//! Identity and version hints from the tokens used in Xtream catalog titles.

use crate::text::fold;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct VodTitle<'a> {
    pub title: &'a str,
    pub year: Option<i32>,
    pub language: Option<&'static str>,
    pub quality: Option<&'static str>,
    pub codec: Option<&'static str>,
    pub cut: Option<&'static str>,
}

impl VodTitle<'_> {
    pub fn normalized(&self) -> String {
        fold(self.title)
    }
}

fn language(tag: &str) -> Option<&'static str> {
    Some(match tag.to_ascii_uppercase().as_str() {
        "EN" | "ENG" | "UK" | "US" => "English",
        "FR" | "FRA" | "FRE" | "VF" | "VFF" | "VFQ" => "French",
        "AR" | "ARA" => "Arabic",
        "ES" | "SPA" | "LATINO" => "Spanish",
        "DE" | "GER" | "DEU" => "German",
        "IT" | "ITA" => "Italian",
        "PT" | "POR" | "BR" => "Portuguese",
        "NL" | "NLD" | "DUT" => "Dutch",
        "TR" | "TUR" => "Turkish",
        "HI" | "HIN" => "Hindi",
        "RU" | "RUS" => "Russian",
        "JA" | "JP" | "JPN" => "Japanese",
        "KO" | "KOR" => "Korean",
        "ZH" | "CN" | "CHI" => "Chinese",
        "MULTI" | "DUAL AUDIO" => "Multi-audio",
        _ => return None,
    })
}

fn set_suffix(parsed: &mut VodTitle<'_>, tag: &str, delimited: bool) -> bool {
    let (slot, value) = match tag.to_ascii_lowercase().as_str() {
        "2160p" | "4k" | "uhd" => (&mut parsed.quality, "4K"),
        "1080p" | "fhd" => (&mut parsed.quality, "1080p"),
        "720p" => (&mut parsed.quality, "720p"),
        "hd" => (&mut parsed.quality, "HD"),
        "480p" | "sd" => (&mut parsed.quality, "SD"),
        "hevc" | "h265" | "h.265" | "x265" => (&mut parsed.codec, "HEVC"),
        "avc" | "h264" | "h.264" | "x264" => (&mut parsed.codec, "H.264"),
        "av1" => (&mut parsed.codec, "AV1"),
        "extended" | "extended cut" | "extended edition" => (&mut parsed.cut, "Extended cut"),
        "directors cut" | "director's cut" | "director’s cut" => {
            (&mut parsed.cut, "Director’s cut")
        }
        "theatrical" | "theatrical cut" => (&mut parsed.cut, "Theatrical cut"),
        "unrated" => (&mut parsed.cut, "Unrated"),
        _ => {
            if delimited {
                if let Ok(year @ 1888..=2100) = tag.parse::<i32>() {
                    if tag.len() == 4 {
                        parsed.year.get_or_insert(year);
                        return true;
                    }
                }
                if let Some(value) = language(tag) {
                    parsed.language.get_or_insert(value);
                    return true;
                }
            }
            return false;
        }
    };
    slot.get_or_insert(value);
    true
}

pub fn parse(name: &str) -> VodTitle<'_> {
    let mut parsed = VodTitle {
        title: name.trim(),
        ..Default::default()
    };
    loop {
        let title = parsed.title.trim_start_matches(['|', ' ', '-']);
        let prefix = if let Some(bracketed) = title.strip_prefix('[') {
            bracketed
                .split_once(']')
                .map(|(tag, rest)| (tag, rest.trim_start_matches(['|', ':', ' ', '-'])))
        } else {
            ["|", ":", " - "]
                .iter()
                .filter_map(|sep| title.split_once(sep))
                .min_by_key(|(prefix, _)| prefix.len())
        };
        let Some((tag, rest)) = prefix else { break };
        let Some(lang) = language(tag.trim()) else {
            break;
        };
        if rest.trim().is_empty() {
            break;
        }
        parsed.language.get_or_insert(lang);
        parsed.title = rest.trim();
    }
    loop {
        let title = parsed.title;
        let bracketed = [('(', ')'), ('[', ']')]
            .into_iter()
            .find_map(|(open, close)| {
                let tail = title.strip_suffix(close)?;
                tail.rsplit_once(open)
            });
        if let Some((rest, tag)) = bracketed {
            if !rest.trim().is_empty() && set_suffix(&mut parsed, tag.trim(), true) {
                parsed.title = rest.trim_end_matches(['|', ' ', '-']);
                continue;
            }
        }
        // Try multi-word cuts before a single trailing resolution or codec token.
        let mut words = title.rmatch_indices(char::is_whitespace);
        let suffixes: Vec<_> = words.by_ref().take(3).map(|(i, _)| i).collect();
        if let Some(rest) = suffixes.into_iter().rev().find_map(|i| {
            let rest = title[..i].trim_end_matches(['|', ' ', '-']);
            (!rest.is_empty() && set_suffix(&mut parsed, title[i..].trim(), false)).then_some(rest)
        }) {
            parsed.title = rest;
            continue;
        }
        break;
    }
    parsed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_provider_tags_without_stripping_title_punctuation_or_bare_years() {
        let en = parse("EN - Dune Part Two (2024) 4K");
        assert_eq!(
            (en.title, en.year, en.quality, en.language),
            ("Dune Part Two", Some(2024), Some("4K"), Some("English"))
        );
        let multi = parse("MULTI | Dune: Part Two [HEVC]");
        assert_eq!(en.normalized(), multi.normalized());
        assert_eq!(multi.codec, Some("HEVC"));
        assert_eq!(multi.language, Some("Multi-audio"));
        let cut = parse("[FR] Blade Runner (1982) Director’s Cut FHD");
        assert_eq!(
            (cut.title, cut.year, cut.cut),
            ("Blade Runner", Some(1982), Some("Director’s cut"))
        );
        assert_eq!(parse("IT (2017)").title, "IT");
        assert_eq!(parse("Blade Runner 2049").title, "Blade Runner 2049");
        assert_eq!(parse("Dune: Part Two").title, "Dune: Part Two");
    }
}
