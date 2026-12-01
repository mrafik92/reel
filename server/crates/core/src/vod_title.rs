//! Identity and version hints from the tokens used in Xtream catalog titles.
//!
//! Shared by TMDB matching (`reel_metadata::vod_match`, #138), catalog grouping
//! (`reel_iptv::grouping`, #137) and anything else that needs one identity per IPTV title.

use crate::text::fold;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct VodTitle<'a> {
    pub title: &'a str,
    pub year: Option<i32>,
    pub language: Option<&'static str>,
    pub quality: Option<&'static str>,
    pub codec: Option<&'static str>,
    pub hdr: Option<&'static str>,
    pub cut: Option<&'static str>,
}

impl VodTitle<'_> {
    pub fn normalized(&self) -> String {
        fold(self.title)
    }

    /// Higher is better; an entry without a quality tag ranks between SD and HD.
    pub fn quality_rank(&self) -> u8 {
        match self.quality {
            Some("4K") => 5,
            Some("1080p") => 4,
            Some("HD" | "720p") => 3,
            Some("SD") => 1,
            _ => 2,
        }
    }

    /// 0 for a codec every client decodes (H.264 or untagged), 1 for HEVC / AV1.
    pub fn codec_cost(&self) -> u8 {
        u8::from(matches!(self.codec, Some("HEVC" | "AV1")))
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
        "hdr" | "hdr10" | "hdr10+" => (&mut parsed.hdr, "HDR"),
        "dv" | "dolby vision" | "dovi" => (&mut parsed.hdr, "Dolby Vision"),
        "extended" | "extended cut" | "extended edition" => (&mut parsed.cut, "Extended cut"),
        "directors cut" | "director's cut" | "director’s cut" => {
            (&mut parsed.cut, "Director’s cut")
        }
        "theatrical" | "theatrical cut" => (&mut parsed.cut, "Theatrical cut"),
        "unrated" => (&mut parsed.cut, "Unrated"),
        "remastered" => (&mut parsed.cut, "Remastered"),
        "imax" => (&mut parsed.cut, "IMAX"),
        "3d" => (&mut parsed.cut, "3D"),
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

    #[test]
    fn reads_messy_provider_names() {
        // name → title, year, language, quality, cut
        type Case<'a> = (
            &'a str,
            &'a str,
            Option<i32>,
            Option<&'a str>,
            Option<&'a str>,
            Option<&'a str>,
        );
        let cases: [Case; 8] = [
            (
                "FR - Dune : Deuxième Partie (2024)",
                "Dune : Deuxième Partie",
                Some(2024),
                Some("French"),
                None,
                None,
            ),
            (
                "The Thing (1982) FHD",
                "The Thing",
                Some(1982),
                None,
                Some("1080p"),
                None,
            ),
            (
                "Blade Runner (1982) [Theatrical]",
                "Blade Runner",
                Some(1982),
                None,
                None,
                Some("Theatrical cut"),
            ),
            (
                "Oppenheimer (2023) 4K HDR [IMAX]",
                "Oppenheimer",
                Some(2023),
                None,
                Some("4K"),
                Some("IMAX"),
            ),
            (
                "AR | The Thing",
                "The Thing",
                None,
                Some("Arabic"),
                None,
                None,
            ),
            ("1917 (2019)", "1917", Some(2019), None, None, None),
            (
                "Avatar (2009) Extended Edition SD",
                "Avatar",
                Some(2009),
                None,
                Some("SD"),
                Some("Extended cut"),
            ),
            ("4K", "4K", None, None, None, None),
        ];
        for (name, title, year, language, quality, cut) in cases {
            let p = parse(name);
            assert_eq!(
                (p.title, p.year, p.language, p.quality, p.cut),
                (title, year, language, quality, cut),
                "{name}"
            );
        }
        assert_eq!(parse("Oppenheimer (2023) 4K HDR").hdr, Some("HDR"));
        assert!(parse("X 4K").quality_rank() > parse("X FHD").quality_rank());
        assert!(parse("X").quality_rank() > parse("X SD").quality_rank());
        assert_eq!(
            (parse("X [HEVC]").codec_cost(), parse("X").codec_cost()),
            (1, 0)
        );
    }
}
