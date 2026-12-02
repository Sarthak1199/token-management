"use client";

export const PAGE_SIZE = 10;

/** "Showing 11 to 20 of 34" with Previous / numbered pages / Next. Renders nothing for one page. */
export default function Pager({ page, total, onPage, label }: { page: number; total: number; onPage: (p: number) => void; label: string }) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (total <= PAGE_SIZE) return null;
  const from = (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(total, page * PAGE_SIZE);

  // 1 … 4 5 [6] 7 8 … 20
  const nums: (number | "gap")[] = [];
  for (let i = 1; i <= pages; i++) {
    if (i === 1 || i === pages || Math.abs(i - page) <= 1) nums.push(i);
    else if (nums[nums.length - 1] !== "gap") nums.push("gap");
  }

  return (
    <nav className="pager" aria-label={`${label} pages`}>
      <span className="muted num" style={{ fontSize: 14 }}>Showing {from} to {to} of {total}</span>
      <div className="pager-btns">
        <button type="button" className="pgbtn" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">‹</button>
        {nums.map((n, i) =>
          n === "gap" ? (
            <span key={`g${i}`} className="pggap" aria-hidden>…</span>
          ) : (
            <button key={n} type="button" className={`pgbtn${n === page ? " on" : ""}`} aria-current={n === page ? "page" : undefined} aria-label={`Page ${n}`} onClick={() => onPage(n)}>{n}</button>
          ),
        )}
        <button type="button" className="pgbtn" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">›</button>
      </div>
    </nav>
  );
}
