//! Core: domain types, DB pool, migrations, config, error types.

pub mod config;
pub mod db;
pub mod episode_title;
pub mod error;
pub mod events;
pub mod fsperm;
pub mod identity;
pub mod text;
pub mod vod_title;

pub use config::{Config, LibraryConfig};
pub use error::{Error, Result};
pub use events::{RequestState, ServerEvent};
