/** Shown the moment a link is clicked, while the next page loads its data (so a click never looks ignored). */
export default function Loading() {
  return (
    <main className="gut" aria-busy="true">
      <div className="wrap view" style={{ minHeight: "60vh", display: "grid", placeItems: "center" }}>
        <p className="vsub" role="status" style={{ margin: 0, fontSize: 15 }}><span className="spinner" aria-hidden="true" />Loading…</p>
      </div>
    </main>
  );
}
