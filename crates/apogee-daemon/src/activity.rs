use apogee_protocol::{ActivityState, SurfaceRole, WallpaperConfig};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct WindowEntry {
    state: ActivityState,
    generation: u64,
}

/// Evaluates whether a single primary window's `ActivityState` requires wallpaper suspension
/// under the active `WallpaperConfig` policy.
pub const fn activity_requires_suspension(state: ActivityState, cfg: &WallpaperConfig) -> bool {
    match state {
        ActivityState::Blurred | ActivityState::Hidden => cfg.pause_on_blur,
        ActivityState::Streaming | ActivityState::Scrolling => cfg.pause_on_streaming,
        ActivityState::Active | ActivityState::Typing | ActivityState::Idle => false,
    }
}

/// Multi-window `PerfGovernor` aggregator for the shared `apogee-wallpaper` worker.
///
/// Tracks `ActivityState` per connected `SurfaceRole::Primary` `window_id` and ignores
/// `SurfaceRole::SubPanel` surfaces for wallpaper suspension decisions.
///
/// Invariants:
/// - The shared worker is paused (`should_suspend == true`) ONLY when **all** connected primary
///   windows require suspension, or when `0` primary windows are connected.
/// - An unfocused/blurred/streaming secondary window NEVER freezes an active foreground window.
#[derive(Debug, Default)]
pub struct WindowActivityAggregator {
    primary_windows: HashMap<String, WindowEntry>,
    next_generation: u64,
}

impl WindowActivityAggregator {
    pub fn new() -> Self {
        Self::default()
    }

    /// Register a connected renderer surface.
    ///
    /// - `SurfaceRole::Primary`: tracked with initial state `ActivityState::Active`, returning a
    ///   non-zero monotonic connection generation token (useful for preventing reconnect teardown races).
    /// - `SurfaceRole::SubPanel`: ignored for wallpaper suspension decisions (returns `0`; also removes
    ///   any stale primary entry under the same `window_id`).
    pub fn register_window(&mut self, window_id: impl Into<String>, role: SurfaceRole) -> u64 {
        let id = window_id.into();
        if role != SurfaceRole::Primary {
            self.primary_windows.remove(&id);
            return 0;
        }
        self.next_generation = self.next_generation.checked_add(1).unwrap_or(1);
        let generation = self.next_generation;
        self.primary_windows.insert(
            id,
            WindowEntry {
                state: ActivityState::Active,
                generation,
            },
        );
        generation
    }

    /// Update the `ActivityState` of a registered primary window.
    /// Returns `false` (no-op) for unregistered or `SurfaceRole::SubPanel` windows.
    pub fn update_activity(&mut self, window_id: &str, state: ActivityState) -> bool {
        let Some(entry) = self.primary_windows.get_mut(window_id) else {
            return false;
        };
        entry.state = state;
        true
    }

    /// Generation-checked activity update so a superseded WebSocket connection closing/flushing
    /// cannot overwrite a freshly reconnected connection for the same `window_id`.
    pub fn update_activity_generation(
        &mut self,
        window_id: &str,
        generation: u64,
        state: ActivityState,
    ) -> bool {
        let Some(entry) = self.primary_windows.get_mut(window_id) else {
            return false;
        };
        if entry.generation != generation {
            return false;
        }
        entry.state = state;
        true
    }

    /// Remove a disconnected window unconditionally. Returns `true` if a primary window was removed.
    pub fn remove_window(&mut self, window_id: &str) -> bool {
        self.primary_windows.remove(window_id).is_some()
    }

    /// Generation-checked window removal on WebSocket close.
    /// Prevents a stale connection teardown from evicting a newer reconnected primary window.
    pub fn remove_window_generation(&mut self, window_id: &str, generation: u64) -> bool {
        if self
            .primary_windows
            .get(window_id)
            .is_some_and(|entry| entry.generation == generation)
        {
            self.primary_windows.remove(window_id);
            return true;
        }
        false
    }

    /// Number of currently connected primary windows.
    pub fn primary_window_count(&self) -> usize {
        self.primary_windows.len()
    }

    /// Current tracked `ActivityState` for a primary window, if connected.
    pub fn window_state(&self, window_id: &str) -> Option<ActivityState> {
        self.primary_windows.get(window_id).map(|e| e.state)
    }

    /// Whether the shared `apogee-wallpaper` worker should be suspended under `cfg`.
    ///
    /// Returns `true` iff `0` primary windows are connected OR every connected primary window
    /// requires suspension under `cfg`.
    pub fn should_suspend(&self, cfg: &WallpaperConfig) -> bool {
        if self.primary_windows.is_empty() {
            return true;
        }
        self.primary_windows
            .values()
            .all(|entry| activity_requires_suspension(entry.state, cfg))
    }

    /// Whether the shared worker should be suspended under the default strict `PerfGovernor`
    /// ambient suspension policy (`ActivityState::should_suspend_ambient`).
    pub fn should_suspend_default(&self) -> bool {
        if self.primary_windows.is_empty() {
            return true;
        }
        self.primary_windows
            .values()
            .all(|entry| entry.state.should_suspend_ambient())
    }

    /// Compute the aggregate `ActivityState` to dispatch to `WallpaperSupervisor::on_activity`.
    ///
    /// - If at least one primary window does not require suspension under `cfg`, returns
    ///   `ActivityState::Active` (ensuring the shared worker remains running).
    /// - If `0` primary windows are connected, returns `ActivityState::Hidden`.
    /// - If all primary windows require suspension, returns the highest-priority suspending
    ///   state present (`Hidden` > `Blurred` > `Streaming` > `Scrolling`).
    pub fn effective_activity(&self, cfg: &WallpaperConfig) -> ActivityState {
        if self.primary_windows.is_empty() {
            return ActivityState::Hidden;
        }
        if !self.should_suspend(cfg) {
            return ActivityState::Active;
        }
        let mut best = ActivityState::Scrolling;
        let mut best_rank = 0u8;
        for entry in self.primary_windows.values() {
            let rank = match entry.state {
                ActivityState::Hidden => 4,
                ActivityState::Blurred => 3,
                ActivityState::Streaming => 2,
                ActivityState::Scrolling => 1,
                _ => 0,
            };
            if rank > best_rank {
                best_rank = rank;
                best = entry.state;
            }
        }
        if best_rank == 0 {
            ActivityState::Hidden
        } else {
            best
        }
    }
}
