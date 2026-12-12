//! Photos received from a phone, held until the user picks the Cockpit Terminal to paste them into.
//! Canonical spec: the tests below.

use std::path::{Path, PathBuf};

use crate::photo_receiver::KEEP_SAVED_FOR;
use crate::protocol::PhotoDelivery;

/// A delivery taken out of the inbox while it is pasted, so it can be put back if the paste fails.
pub struct Pending {
    delivery: PhotoDelivery,
    paths: Vec<PathBuf>,
}

impl Pending {
    pub fn paths(&self) -> &[PathBuf] {
        &self.paths
    }
}

#[derive(Default)]
pub struct PhotoInbox {
    pending: Vec<Pending>,
}

impl PhotoInbox {
    /// Holds the saved images and returns the new delivery's id. Deliveries whose images have been
    /// cleaned away by now are dropped.
    pub fn add(&mut self, paths: Vec<PathBuf>, recommended: Vec<String>, now_ms: u64) -> String {
        let oldest_kept = now_ms.saturating_sub(KEEP_SAVED_FOR.as_millis() as u64);
        self.pending.retain(|p| p.delivery.received_at_ms >= oldest_kept);
        let delivery_id = uuid::Uuid::new_v4().to_string();
        self.pending.push(Pending {
            delivery: PhotoDelivery {
                delivery_id: delivery_id.clone(),
                image_count: paths.len() as u32,
                recommended,
                received_at_ms: now_ms,
            },
            paths,
        });
        delivery_id
    }

    /// Oldest first.
    pub fn deliveries(&self) -> Vec<PhotoDelivery> {
        self.pending.iter().map(|p| p.delivery.clone()).collect()
    }

    pub fn paths(&self, delivery_id: &str) -> Option<&[PathBuf]> {
        self.find(delivery_id).map(|p| p.paths.as_slice())
    }

    pub fn image(&self, delivery_id: &str, index: usize) -> Option<&Path> {
        self.find(delivery_id)?.paths.get(index).map(PathBuf::as_path)
    }

    pub fn remove(&mut self, delivery_id: &str) -> Option<Vec<PathBuf>> {
        self.take(delivery_id).map(|p| p.paths)
    }

    pub fn take(&mut self, delivery_id: &str) -> Option<Pending> {
        let at = self.pending.iter().position(|p| p.delivery.delivery_id == delivery_id)?;
        Some(self.pending.remove(at))
    }

    /// Puts a taken delivery back in its place by arrival, under the same id.
    pub fn put_back(&mut self, pending: Pending) {
        let at = self
            .pending
            .iter()
            .position(|p| p.delivery.received_at_ms > pending.delivery.received_at_ms)
            .unwrap_or(self.pending.len());
        self.pending.insert(at, pending);
    }

    fn find(&self, delivery_id: &str) -> Option<&Pending> {
        self.pending.iter().find(|p| p.delivery.delivery_id == delivery_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 10 * 24 * 60 * 60 * 1000;

    fn paths(names: &[&str]) -> Vec<PathBuf> {
        names.iter().map(PathBuf::from).collect()
    }

    #[test]
    fn a_delivery_is_listed_with_its_count_and_recommendations() {
        let mut inbox = PhotoInbox::default();
        let id = inbox.add(paths(&["/a.jpg", "/b.jpg"]), vec!["w1".into()], NOW);
        let listed = inbox.deliveries();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].delivery_id, id);
        assert_eq!(listed[0].image_count, 2);
        assert_eq!(listed[0].recommended, ["w1"]);
        assert_eq!(listed[0].received_at_ms, NOW);
    }

    #[test]
    fn deliveries_are_listed_oldest_first() {
        let mut inbox = PhotoInbox::default();
        let first = inbox.add(paths(&["/a.jpg"]), vec![], NOW);
        let second = inbox.add(paths(&["/b.jpg"]), vec![], NOW + 1);
        let ids: Vec<_> = inbox.deliveries().into_iter().map(|d| d.delivery_id).collect();
        assert_eq!(ids, [first, second]);
    }

    #[test]
    fn images_are_found_by_delivery_and_position() {
        let mut inbox = PhotoInbox::default();
        let id = inbox.add(paths(&["/a.jpg", "/b.png"]), vec![], NOW);
        assert_eq!(inbox.image(&id, 1), Some(Path::new("/b.png")));
        assert_eq!(inbox.image(&id, 2), None);
        assert_eq!(inbox.image("unknown", 0), None);
    }

    #[test]
    fn removing_a_delivery_hands_back_its_images_once() {
        let mut inbox = PhotoInbox::default();
        let id = inbox.add(paths(&["/a.jpg"]), vec![], NOW);
        assert_eq!(inbox.remove(&id), Some(paths(&["/a.jpg"])));
        assert_eq!(inbox.remove(&id), None);
        assert!(inbox.deliveries().is_empty());
    }

    #[test]
    fn a_delivery_older_than_its_images_is_dropped_when_another_arrives() {
        let mut inbox = PhotoInbox::default();
        let old = inbox.add(paths(&["/a.jpg"]), vec![], NOW);
        let later = NOW + KEEP_SAVED_FOR.as_millis() as u64 + 1;
        inbox.add(paths(&["/b.jpg"]), vec![], later);
        assert!(inbox.paths(&old).is_none());
        assert_eq!(inbox.deliveries().len(), 1);
    }

    #[test]
    fn a_taken_delivery_goes_back_in_its_place_under_the_same_id() {
        let mut inbox = PhotoInbox::default();
        let first = inbox.add(paths(&["/a.jpg"]), vec!["w1".into()], NOW);
        let second = inbox.add(paths(&["/b.jpg"]), vec![], NOW + 1);
        let taken = inbox.take(&first).unwrap();
        assert_eq!(taken.paths(), paths(&["/a.jpg"]));
        assert!(inbox.paths(&first).is_none());

        inbox.put_back(taken);
        let listed = inbox.deliveries();
        let ids: Vec<_> = listed.iter().map(|d| d.delivery_id.clone()).collect();
        assert_eq!(ids, [first.clone(), second]);
        assert_eq!(listed[0].recommended, ["w1"]);
        assert_eq!(inbox.paths(&first), Some(paths(&["/a.jpg"]).as_slice()));
    }
}
