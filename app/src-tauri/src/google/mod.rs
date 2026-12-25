//! Two-way Google Calendar sync.
//!
//! Each Google calendar the user links maps to a local calendar (by name).
//! Its events are ordinary event files in `Calendar/`, so they work offline,
//! are searchable and linkable, and stay in the vault if Google goes away.
//! Extra frontmatter on those files: `google_id`, `google_cal`, and for some
//! `google_recurring` (a moved/changed occurrence of a repeating event),
//! `overridden` (dates of such occurrences), `occurrences` (explicit dates for
//! repeat rules Commonplace can't expand) and `google_readonly`.
//!
//! - Settings (no secrets): `.commonplace/google.json`.
//! - Sync state (sync tokens and, per event, the last synced content hash and
//!   etag): `.commonplace/google-state.json`. Deleting it is safe: the next sync is a
//!   full one and matches events by `google_id`.
//! - The OAuth client secret and refresh token live in the macOS Keychain.
//!
//! Sync = pull (incremental with a sync token), then push local changes.
//! When both sides changed the same event, the newer edit wins. A deletion on
//! one side removes the event on the other, unless it was edited meanwhile
//! (then the edit wins and the event is kept). Local files go to
//! `.commonplace/trash`, never deleted outright.

use crate::{calendar, journal, markdown, vault::Vault};
use anyhow::{anyhow, bail, Result};
use base64::Engine;
use chrono::{DateTime, Duration, Local, NaiveDate, NaiveTime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as Json};
use serde_yaml::Value;
use sha2::Digest;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    sync::{LazyLock, Mutex},
};

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const API: &str = "https://www.googleapis.com/calendar/v3";
const SCOPES: &str = "openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly";
const KEYCHAIN: &str = "io.github.yhe10u.commonplace.google";
/// One-off events that ended more than this many days ago aren't copied in.
const KEEP_PAST_DAYS: i64 = 365;

mod auth;
mod convert;
mod engine;
mod files;
mod net;
mod remote;
mod store;
#[cfg(test)]
mod tests;

// what the rest of the app uses
pub use self::auth::{available, connect, GoogleCal};
pub use self::engine::{sync, Report};
pub(crate) use self::files::event_paths;
pub use self::store::{connected, disconnect, save_links, settings, LinkedCal, Settings};
pub(crate) use self::store::write_settings;

// the pieces share names with each other, not with the app
use self::{convert::*, files::*, net::*, remote::*, store::*};
#[cfg(test)]
use self::engine::*;
