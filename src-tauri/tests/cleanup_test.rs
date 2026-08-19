//! Removes the fixture the acceptance scenario leaves in the real database.
//!
//! ```text
//! cargo test --test cleanup_test -- --ignored --nocapture
//! ```

use fogo_lib::secrets::SecretStore;
use fogo_lib::storage::{collections, history, workspaces, Db};

#[test]
#[ignore = "modifies the real application database"]
fn remove_acceptance_fixture() {
    let Some(path) = fogo_lib::storage::default_path() else {
        println!("no data directory; nothing to clean");
        return;
    };
    if !path.exists() {
        println!("no database at {}; nothing to clean", path.display());
        return;
    }

    let db = Db::open(&path).expect("open");
    // The real vault, so credentials belonging to removed requests go too.
    let store = SecretStore::open();

    let removed = db
        .with_transaction(|tx| {
            let mut removed = 0;
            for workspace in workspaces::list(tx)? {
                for collection in collections::list(tx, &workspace.id)? {
                    if collection.name == "Test API" || collection.name == "Test API Copy" {
                        collections::delete(tx, &store, &collection.id)?;
                        removed += 1;
                    }
                }
                history::clear(tx, &workspace.id)?;
            }
            Ok(removed)
        })
        .expect("cleanup");

    println!("removed {removed} fixture collection(s) and cleared history");
}
