//! The commands the page can call, grouped by what they work on. Each file holds one group;
//! `lib.rs` lists them all in the handler. Every command returns `Res`, an error as plain text.
use crate::vault::Vault;
use std::sync::{Arc, RwLock};

pub(crate) type Res<T> = Result<T, String>;

pub(crate) fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// The open vault, if any. Shared by every command.
#[derive(Default)]
pub struct AppState {
    pub(crate) vault: RwLock<Option<Arc<Vault>>>,
}

impl AppState {
    pub(crate) fn vault(&self) -> Res<Arc<Vault>> {
        self.vault.read().unwrap().clone().ok_or_else(|| "No vault is open".to_string())
    }
}

pub mod app;
pub mod calendar;
pub mod capture;
pub mod claude;
pub mod collections;
pub mod google;
pub mod habits;
pub mod ideas;
pub mod journal;
pub mod links;
pub mod locks;
pub mod lookup;
pub mod notes;
pub mod system;
