//! Lightweight process-wide locale state synced from the frontend settings.

use std::sync::atomic::{AtomicU8, Ordering};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Locale {
    ZhCn = 0,
    EnUs = 1,
}

static CURRENT_LOCALE: AtomicU8 = AtomicU8::new(Locale::ZhCn as u8);

pub fn set_locale(tag: &str) {
    let locale = if tag.to_ascii_lowercase().starts_with("zh") {
        Locale::ZhCn
    } else {
        Locale::EnUs
    };
    CURRENT_LOCALE.store(locale as u8, Ordering::Relaxed);
}

pub fn current() -> Locale {
    if CURRENT_LOCALE.load(Ordering::Relaxed) == Locale::EnUs as u8 {
        Locale::EnUs
    } else {
        Locale::ZhCn
    }
}

pub fn is_en() -> bool {
    current() == Locale::EnUs
}

pub fn tr(zh: &'static str, en: &'static str) -> &'static str {
    match current() {
        Locale::ZhCn => zh,
        Locale::EnUs => en,
    }
}
