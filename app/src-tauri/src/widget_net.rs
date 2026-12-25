//! Closes the ways out of a custom Home widget that no content security policy covers in WebKit:
//! WebRTC, which talks to any STUN or TURN server, and preconnect and DNS prefetch, which connect to
//! or look up any host name. See widgets/Custom.tsx.
//!
//! Three things, each for a different route: WebRTC is switched off, preconnect is switched off, and
//! a content rule blocks what is left (DNS prefetch and `<a ping>`). All apply to the whole webview,
//! so they cover every frame a widget can make; the app's own pages use none of these. The two
//! switches are private WebKit API, which is fine outside the App Store. If either or the rule can't
//! be applied, widgets are given no data.

use std::sync::mpsc::{self, Sender};
use std::time::Duration;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{ClassType, MainThreadMarker, msg_send, sel};
use objc2_foundation::{NSArray, NSError, NSString};
use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore, WKPreferences, WKWebView};

/// WebKit classes preconnect, DNS prefetch, `<a ping>` and beacons as "ping" loads.
const RULES: &str = r#"[{"trigger":{"url-filter":".*","resource-type":["ping"]},"action":{"type":"block"}}]"#;

type Done = Sender<Result<(), String>>;

/// Apply the block to this window's webview and wait until it holds. Must not be called on the
/// main thread, which does the work.
pub fn block(window: &tauri::WebviewWindow) -> Result<(), String> {
    let (tx, rx) = mpsc::channel();
    window
        // SAFETY: on macOS `inner` is this window's WKWebView, and the closure runs on the main thread
        .with_webview(move |w| unsafe { apply(&*w.inner().cast::<WKWebView>(), tx) })
        .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "WebKit didn't answer".to_string())?
}

unsafe fn apply(view: &WKWebView, done: Done) {
    let Some(mtm) = MainThreadMarker::new() else {
        let _ = done.send(Err("Not on the main thread".into()));
        return;
    };
    let config = unsafe { view.configuration() };
    let preferences = unsafe { config.preferences() };
    if let Err(e) = disable_webrtc(&preferences).and_then(|_| disable_preconnect(&preferences)) {
        let _ = done.send(Err(e));
        return;
    }

    let Some(store) = (unsafe { WKContentRuleListStore::defaultStore(mtm) }) else {
        let _ = done.send(Err("WebKit has no content rule store".into()));
        return;
    };
    let controller = unsafe { config.userContentController() };
    let compiled = RcBlock::new(move |list: *mut WKContentRuleList, error: *mut NSError| {
        // SAFETY: WebKit passes either a list or an error, each valid for this call
        let result = match unsafe { list.as_ref() } {
            Some(list) => {
                unsafe { controller.addContentRuleList(list) };
                Ok(())
            }
            None => Err(match unsafe { error.as_ref() } {
                Some(e) => e.localizedDescription().to_string(),
                None => "WebKit couldn't compile the content rules".into(),
            }),
        };
        let _ = done.send(result);
    });
    unsafe {
        store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(
            Some(&NSString::from_str("widget-network")),
            Some(&NSString::from_str(RULES)),
            Some(&compiled),
        );
    }
}

/// WebKit has no public switch for WebRTC, so this uses a private one (`WKPreferencesPrivate.h`).
/// If a later macOS drops it, this fails.
fn disable_webrtc(preferences: &WKPreferences) -> Result<(), String> {
    let missing = || "This version of WebKit can't turn WebRTC off".to_string();
    // SAFETY: each selector is checked before it is sent, and takes or returns one BOOL
    unsafe {
        let can_set: bool = msg_send![preferences, respondsToSelector: sel!(_setPeerConnectionEnabled:)];
        let can_read: bool = msg_send![preferences, respondsToSelector: sel!(_peerConnectionEnabled)];
        if !can_set || !can_read {
            return Err(missing());
        }
        let _: () = msg_send![preferences, _setPeerConnectionEnabled: false];
        let still_on: bool = msg_send![preferences, _peerConnectionEnabled];
        if still_on { Err(missing()) } else { Ok(()) }
    }
}

/// Preconnect has to go as a whole: WebKit also preconnects by itself when a link meant for a new
/// window is clicked, even in a sandboxed frame that may not open one, and content rules never see
/// that. The switch is private (`+[WKPreferences _features]`, so newer macOS only).
fn disable_preconnect(preferences: &WKPreferences) -> Result<(), String> {
    let missing = || "This version of WebKit can't turn preconnect off".to_string();
    let class = WKPreferences::class();
    // SAFETY: each selector is checked before it is sent; `_features` returns an array of feature
    // objects, each with a string `key`
    unsafe {
        let can_list: bool = msg_send![class, respondsToSelector: sel!(_features)];
        let can_set: bool = msg_send![preferences, respondsToSelector: sel!(_setEnabled:forFeature:)];
        let can_read: bool = msg_send![preferences, respondsToSelector: sel!(_isEnabledForFeature:)];
        if !can_list || !can_set || !can_read {
            return Err(missing());
        }
        let features: Retained<NSArray<AnyObject>> = msg_send![class, _features];
        let mut off = false;
        for feature in features.iter() {
            let key: Retained<NSString> = msg_send![&*feature, key];
            let key = key.to_string();
            if key.starts_with("LinkPreconnect") {
                let _: () = msg_send![preferences, _setEnabled: false, forFeature: &*feature];
                let still_on: bool = msg_send![preferences, _isEnabledForFeature: &*feature];
                if still_on {
                    return Err(missing());
                }
                off |= key == "LinkPreconnect";
            }
        }
        if off { Ok(()) } else { Err(missing()) }
    }
}
