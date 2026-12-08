//! Text helpers shared across crates.

/// Lower-case, strip diacritics, drop apostrophes and turn other punctuation into single spaces.
///
/// Arabic (#483): harakat and tatweel are dropped, the alef forms أ إ آ ٱ become ا, ة becomes ه and
/// ى becomes ي, and Arabic-Indic digits become 0–9, so a search typed without hamza or short vowels
/// still finds the title. Stored `title_norm` columns use this fold: migration 0033 re-folds them.
pub fn fold(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars().flat_map(char::to_lowercase) {
        let rep: &str = match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => "a",
            'ç' | 'ć' | 'č' | 'ĉ' | 'ċ' => "c",
            'ď' | 'đ' => "d",
            'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => "e",
            'ĝ' | 'ğ' | 'ġ' | 'ģ' => "g",
            'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' => "i",
            'ĺ' | 'ļ' | 'ľ' | 'ł' => "l",
            'ñ' | 'ń' | 'ņ' | 'ň' => "n",
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ŏ' | 'ő' => "o",
            'ŕ' | 'ř' | 'ŗ' => "r",
            'ś' | 'š' | 'ş' | 'ŝ' => "s",
            'ţ' | 'ť' | 'ŧ' => "t",
            'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => "u",
            'ý' | 'ÿ' => "y",
            'ź' | 'ż' | 'ž' => "z",
            'ß' => "ss",
            'æ' => "ae",
            'œ' => "oe",
            '\'' | '’' | '‘' => "",
            // Combining marks (decomposed accents, Arabic harakat and the dagger alef) and tatweel.
            '\u{0300}'..='\u{036F}'
            | '\u{0610}'..='\u{061A}'
            | '\u{064B}'..='\u{065F}'
            | '\u{0670}'
            | '\u{06D6}'..='\u{06ED}'
            | '\u{0640}' => "",
            'أ' | 'إ' | 'آ' | 'ٱ' => "ا",
            'ة' => "ه",
            'ى' => "ي",
            '\u{0660}'..='\u{0669}' => {
                out.push(char::from(b'0' + (c as u32 - 0x0660) as u8));
                continue;
            }
            '\u{06F0}'..='\u{06F9}' => {
                out.push(char::from(b'0' + (c as u32 - 0x06F0) as u8));
                continue;
            }
            c if c.is_alphanumeric() => {
                out.push(c);
                continue;
            }
            _ => " ",
        };
        out.push_str(rep);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::fold;

    #[test]
    fn folds_latin() {
        assert_eq!(fold("Amélie: Le  Fabuleux"), "amelie le fabuleux");
        assert_eq!(fold("Ocean's Eleven"), "oceans eleven");
        assert_eq!(fold("Ame\u{0301}lie"), "amelie");
    }

    #[test]
    fn folds_arabic_variants() {
        // hamza forms, ta marbuta, alef maqsura
        assert_eq!(fold("الحب الأول"), fold("الحب الاول"));
        assert_eq!(fold("إبراهيم"), "ابراهيم");
        assert_eq!(fold("آسف"), "اسف");
        assert_eq!(fold("قصة حب"), "قصه حب");
        assert_eq!(fold("مصطفى"), "مصطفي");
        // harakat, shadda and tatweel vanish instead of splitting the word
        assert_eq!(fold("حُبّ"), "حب");
        assert_eq!(fold("حـــب"), "حب");
        // Arabic-Indic and Persian digits
        assert_eq!(fold("الموسم ٢"), "الموسم 2");
        assert_eq!(fold("۱۹۸۲"), "1982");
    }
}
