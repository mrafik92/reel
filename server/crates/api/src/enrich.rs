//! Background enrichment queue adapting TMDB enrichment to the scanner hook.
//!
//! The scanner calls `enrich` for every created item. Seasons/episodes are
//! mapped to their show, and each movie/show id is queued at most once while
//! pending, so a show is enriched once instead of once per episode. Work runs
//! on a background task and never blocks the scan.

use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
    time::Duration,
};

use async_trait::async_trait;
use reel_metadata::Enricher;
use reel_requests::RequestsService;
use reel_scanner::MetadataProvider;
use sqlx::SqlitePool;
use tokio::sync::mpsc;

/// How often shows with missing episode details are looked for.
const RETRY_EVERY: Duration = Duration::from_secs(30 * 60);

pub struct EnrichQueue {
    pool: SqlitePool,
    tx: mpsc::UnboundedSender<i64>,
    pending: Arc<Mutex<HashSet<i64>>>,
}

impl EnrichQueue {
    /// Spawn the worker; must be called inside a tokio runtime.
    /// `requests`: when set, requests are marked available once an enriched item carries their
    /// TMDB id.
    pub fn spawn(
        pool: SqlitePool,
        enricher: Arc<Enricher>,
        requests: Option<RequestsService>,
    ) -> Arc<Self> {
        let (tx, mut rx) = mpsc::unbounded_channel::<i64>();
        let pending: Arc<Mutex<HashSet<i64>>> = Arc::default();
        let (p, pend) = (pool.clone(), pending.clone());
        tokio::spawn(async move {
            while let Some(id) = rx.recv().await {
                match enricher.enrich(&p, id).await {
                    Err(e) => tracing::warn!(item = id, "enrichment failed: {e}"),
                    Ok(()) => {
                        // Scanner glue: a matched library item satisfies in-flight requests.
                        if let Some(rs) = &requests {
                            let tmdb: Option<i64> =
                                sqlx::query_scalar("SELECT tmdb_id FROM media_items WHERE id = ?")
                                    .bind(id)
                                    .fetch_optional(&p)
                                    .await
                                    .ok()
                                    .flatten();
                            if let Some(t) = tmdb
                                && let Err(e) = rs.mark_available_by_tmdb(t).await
                            {
                                tracing::warn!(tmdb = t, "mark_available failed: {e}");
                            }
                        }
                    }
                }
                pend.lock().unwrap().remove(&id);
            }
        });
        Arc::new(Self { pool, tx, pending })
    }

    /// Queue every show whose episodes missed their details (#548). Returns how many were due.
    pub async fn retry_missing(&self) -> reel_metadata::Result<usize> {
        let due = reel_metadata::missing_details::due_shows(&self.pool).await?;
        for &id in &due {
            self.push(id);
        }
        Ok(due.len())
    }

    /// Run [`Self::retry_missing`] shortly after start-up, then every [`RETRY_EVERY`].
    pub fn spawn_retry(self: &Arc<Self>) {
        let queue = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(60)).await;
            loop {
                match queue.retry_missing().await {
                    Ok(0) => {}
                    Ok(n) => tracing::info!(shows = n, "episodes without details: asking again"),
                    Err(e) => tracing::warn!("cannot look for missing episode details: {e}"),
                }
                tokio::time::sleep(RETRY_EVERY).await;
            }
        });
    }

    /// Queue a movie/show unless it is already waiting.
    fn push(&self, root: i64) {
        if self.pending.lock().unwrap().insert(root) {
            let _ = self.tx.send(root);
        }
    }

    /// Walk up to the movie/show that owns `item_id`.
    async fn root_of(&self, mut id: i64) -> Result<Option<i64>, sqlx::Error> {
        for _ in 0..4 {
            let row: Option<(String, Option<i64>)> =
                sqlx::query_as("SELECT kind, parent_id FROM media_items WHERE id = ?")
                    .bind(id)
                    .fetch_optional(&self.pool)
                    .await?;
            match row {
                None => return Ok(None),
                Some((k, _)) if k == "movie" || k == "show" => return Ok(Some(id)),
                Some((_, Some(p))) => id = p,
                Some(_) => return Ok(None),
            }
        }
        Ok(None)
    }
}

#[async_trait]
impl MetadataProvider for EnrichQueue {
    async fn enrich(&self, item_id: i64) -> reel_core::Result<()> {
        if let Some(root) = self.root_of(item_id).await? {
            self.push(root);
        }
        Ok(())
    }
}
