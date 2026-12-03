import { ChannelTag } from "@/components/ui";

/** Taps on a phone number on the website, by source. Shown apart from leads: a tap is not a completed call. */
export function PhoneClicks({ rows }: { rows: { channel: string; clicks: number }[] }) {
  const total = rows.reduce((a, r) => a + r.clicks, 0);
  if (!total) return null;
  return (
    <section className="panel"><div className="ph"><h2>Phone clicks</h2><span>{total} tap{total === 1 ? "" : "s"} on a phone number on the website · not counted as leads, since not every tap becomes a call</span></div>
      <div className="tbl"><table><thead><tr><th>Source</th><th className="n">Clicks</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.channel}><td><ChannelTag channel={r.channel} /></td><td className="n">{r.clicks}</td></tr>)}</tbody></table></div>
    </section>
  );
}
