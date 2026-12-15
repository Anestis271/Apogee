use apogee_platform::current_rss_kb;
use apogee_protocol::{QuotaWindow, TelemetrySnapshot};

/// Clean numeric & bar-based local telemetry aggregator (no liquid vial).
#[derive(Debug, Default)]
pub struct TelemetryCollector {
    context_tokens: u64,
    context_limit: u64,
    cache_hit_pct: f32,
    active_model: Option<String>,
    quota_5h: Option<QuotaWindow>,
    quota_weekly: Option<QuotaWindow>,
}

impl TelemetryCollector {
    pub fn new(context_limit: u64) -> Self {
        Self {
            context_limit,
            ..Self::default()
        }
    }

    pub fn record_context(&mut self, tokens: u64, cache_hit_pct: f32, model: Option<String>) {
        self.context_tokens = tokens;
        self.cache_hit_pct = cache_hit_pct.clamp(0.0, 100.0);
        if model.is_some() {
            self.active_model = model;
        }
    }

    pub fn record_quotas(&mut self, quota_5h: Option<QuotaWindow>, quota_weekly: Option<QuotaWindow>) {
        self.quota_5h = quota_5h;
        self.quota_weekly = quota_weekly;
    }

    pub fn snapshot(&self) -> TelemetrySnapshot {
        TelemetrySnapshot {
            context_tokens: self.context_tokens,
            context_limit: self.context_limit,
            cache_hit_pct: self.cache_hit_pct,
            active_model: self.active_model.clone(),
            quota_5h: self.quota_5h.clone(),
            quota_weekly: self.quota_weekly.clone(),
            daemon_rss_kb: current_rss_kb(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_clamps_cache_hit() {
        let mut col = TelemetryCollector::new(512_000);
        col.record_context(128_000, 142.0, Some("gemini-pro".into()));
        let snap = col.snapshot();
        assert_eq!(snap.context_tokens, 128_000);
        assert_eq!(snap.context_limit, 512_000);
        assert_eq!(snap.cache_hit_pct, 100.0);
    }
}
