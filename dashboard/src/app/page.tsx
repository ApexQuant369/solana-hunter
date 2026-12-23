"use client";

import { useEffect, useState } from "react";
import { api, type DiscoveryCandidateView, type DiscoveryTokenView, type WalletEntityDetail, type WalletEntityView, type WhaleSignalView } from "@/lib/api";
import { TokenAvatar } from "@/components/TokenAvatar";

const short = (value: string) => `${value.slice(0, 5)}…${value.slice(-5)}`;
const usd = (value: number | null) => value === null ? "—" : value < 0.01 ? `$${value.toPrecision(4)}` : `$${value.toFixed(4)}`;
const age = (iso: string) => {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds / 3600)}h`;
};

function Score({ value }: { value: number }) {
  const tone = value >= 70 ? "text-emerald-300 bg-emerald-400/10" : value >= 50 ? "text-amber-300 bg-amber-400/10" : "text-zinc-400 bg-zinc-800";
  return <span className={`inline-flex min-w-14 justify-center rounded-md px-2 py-1 font-mono text-sm font-semibold ${tone}`}>{value.toFixed(0)}</span>;
}

export default function WhaleRadarPage() {
  const [signals, setSignals] = useState<WhaleSignalView[]>([]);
  const [entities, setEntities] = useState<WalletEntityView[]>([]);
  const [discovered, setDiscovered] = useState<DiscoveryCandidateView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [openWallet, setOpenWallet] = useState<string | null>(null);
  const [walletTokens, setWalletTokens] = useState<Record<string, DiscoveryTokenView[]>>({});
  const [loadingWallet, setLoadingWallet] = useState<string | null>(null);
  const [trackerPanel, setTrackerPanel] = useState(false);
  const [trackerQuery, setTrackerQuery] = useState("");
  const [selectedEntity, setSelectedEntity] = useState<number | null>(null);
  const [entityDetail, setEntityDetail] = useState<WalletEntityDetail | null>(null);
  const [loadingEntity, setLoadingEntity] = useState(false);
  useEffect(() => {
    const load = () => Promise.all([api.whaleSignals(), api.walletEntities(), api.discoveryCandidates()])
      .then(([nextSignals, nextEntities, nextDiscovered]) => { setSignals(nextSignals); setEntities(nextEntities); setDiscovered(nextDiscovered); setError(null); })
      .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
    void load();
    const timer = setInterval(() => void load(), 3_000);
    return () => clearInterval(timer);
  }, []);
  const qualified = signals.filter((signal) => signal.status === "qualified").length;
  const addRoot = async (event: React.FormEvent) => {
    event.preventDefault(); setSaving(true); setError(null);
    try { await api.createWalletEntity(address, label); setAddress(""); setLabel(""); setEntities(await api.walletEntities()); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setSaving(false); }
  };
  const toggleWallet = async (wallet: string) => {
    if (openWallet === wallet) { setOpenWallet(null); return; }
    setOpenWallet(wallet);
    if (walletTokens[wallet]) return;
    setLoadingWallet(wallet);
    try {
      const tokens = await api.discoveryTokens(wallet);
      setWalletTokens((current) => ({ ...current, [wallet]: tokens }));
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setLoadingWallet(null); }
  };
  const inspectEntity = async (id: number) => {
    setSelectedEntity(id); setLoadingEntity(true); setEntityDetail(null);
    try { setEntityDetail(await api.walletEntityDetail(id)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setLoadingEntity(false); }
  };
  const filteredEntities = entities.filter((entity) => `${entity.label ?? ""} ${entity.root_address}`.toLowerCase().includes(trackerQuery.toLowerCase()));
  return <div className="space-y-6">
    <section className="grid gap-3 sm:grid-cols-3">
      <button type="button" onClick={() => setTrackerPanel(true)} className="group rounded-xl border border-cyan-400/20 bg-gradient-to-br from-cyan-400/10 to-transparent p-4 text-left transition hover:border-cyan-300/50 hover:bg-cyan-400/10"><p className="flex items-center justify-between text-sm text-zinc-400"><span>Tracked entities</span><span className="text-cyan-400 opacity-70 transition group-hover:translate-x-0.5 group-hover:opacity-100">Lihat detail →</span></p><p className="mt-2 text-3xl font-semibold">{entities.length}</p></button>
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4"><p className="text-sm text-zinc-400">Funding edges</p><p className="mt-2 text-3xl font-semibold">{entities.reduce((sum, entity) => sum + entity.funding_edge_count, 0)}</p></div>
      <div className="rounded-xl border border-emerald-400/20 bg-emerald-400/5 p-4"><p className="text-sm text-zinc-400">Qualified signals</p><p className="mt-2 text-3xl font-semibold text-emerald-300">{qualified}</p></div>
    </section>
    <form onSubmit={addRoot} className="grid gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 md:grid-cols-[1fr_220px_auto]">
      <label className="space-y-1"><span className="text-sm text-zinc-400">Root wallet</span><input required value={address} onChange={(event) => setAddress(event.target.value)} placeholder="Alamat Solana" className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2.5 font-mono text-sm outline-none focus:border-cyan-500" /></label>
      <label className="space-y-1"><span className="text-sm text-zinc-400">Label</span><input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Whale Alpha" className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2.5 text-sm outline-none focus:border-cyan-500" /></label>
      <button disabled={saving} className="self-end rounded-lg bg-cyan-400 px-4 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-cyan-300 disabled:opacity-50">{saving ? "Adding…" : "Add tracker"}</button>
    </form>
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/25 p-4">
      <div className="mb-3 flex items-center justify-between"><div><h2 className="font-semibold">Autonomous discovery</h2><p className="text-sm text-zinc-500">Engine mengamati pembeli awal lintas-token dan mempromosikan performa yang berulang.</p></div><span className="rounded-full bg-cyan-400/10 px-2.5 py-1 text-xs text-cyan-300">ENGINE ON</span></div>
      <div className="grid gap-2 md:grid-cols-2">{discovered.slice(0, 8).map((candidate) => <div key={candidate.wallet_address} className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/70">
        <button type="button" onClick={() => void toggleWallet(candidate.wallet_address)} aria-expanded={openWallet === candidate.wallet_address} className="flex w-full min-w-0 items-center justify-between gap-3 p-3 text-left hover:bg-zinc-900/70"><div className="min-w-0"><p className="break-all font-mono text-sm text-zinc-300">{candidate.wallet_address}</p><p className="mt-1 text-xs text-zinc-500">{candidate.distinct_tokens} tokens · {candidate.win_rate.toFixed(0)}% observed wins · {candidate.status}</p></div><div className="flex shrink-0 items-center gap-2"><Score value={candidate.discovery_score} /><span className="text-zinc-500">{openWallet === candidate.wallet_address ? "▲" : "▼"}</span></div></button>
        {openWallet === candidate.wallet_address && <div className="border-t border-zinc-800 p-3">{loadingWallet === candidate.wallet_address ? <p className="text-sm text-zinc-500">Memuat token…</p> : <div className="space-y-2">{(walletTokens[candidate.wallet_address] ?? []).map((token) => <div key={token.token_mint} className="rounded-md bg-zinc-900/70 p-3"><div className="flex items-start justify-between gap-3"><div className="flex min-w-0 items-center gap-2"><TokenAvatar imageUri={token.image_uri} symbol={token.symbol} /><div><p className="font-semibold text-cyan-300">{token.symbol ?? token.name ?? "Unknown token"}</p><p className="mt-1 break-all font-mono text-xs text-zinc-500">{token.token_mint}</p></div></div><span className={`font-mono text-sm ${token.return_pct !== null && token.return_pct >= 0 ? "text-emerald-300" : "text-red-300"}`}>{token.return_pct === null ? "—" : `${token.return_pct >= 0 ? "+" : ""}${token.return_pct.toFixed(1)}%`}</span></div><div className="mt-2 grid grid-cols-3 gap-2 text-xs text-zinc-500"><span>Entry <b className="block text-zinc-300">{usd(token.entry_price_usd)}</b></span><span>Current <b className="block text-zinc-300">{usd(token.current_price_usd)}</b></span><span>High <b className="block text-zinc-300">{usd(token.highest_price_usd)}</b></span></div></div>)}{(walletTokens[candidate.wallet_address] ?? []).length === 0 && <p className="text-sm text-zinc-500">Belum ada detail token.</p>}</div>}</div>}
      </div>)}{discovered.length === 0 && <p className="text-sm text-zinc-500">Scanner sedang membangun histori kandidat.</p>}</div>
    </section>
    <section>
      <div className="mb-3 flex items-end justify-between gap-4"><div><h1 className="text-xl font-semibold">Whale Radar</h1><p className="mt-1 text-sm text-zinc-500">Pembelian dari wallet yang terhubung ke funding graph whale.</p></div><span className="rounded-full border border-zinc-800 px-3 py-1 text-xs text-zinc-400">refresh 3s</span></div>
      {error && <div className="mb-3 rounded-lg border border-red-900 bg-red-950/40 p-3 text-sm text-red-300">{error}</div>}
      <div className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-950"><table className="w-full min-w-[850px] text-sm">
        <thead className="bg-zinc-900/80 text-left text-xs uppercase tracking-wider text-zinc-500"><tr><th className="px-4 py-3">Entity / wallet</th><th className="px-4 py-3">Token</th><th className="px-4 py-3">Buy</th><th className="px-4 py-3">Hop</th><th className="px-4 py-3">Funding</th><th className="px-4 py-3">Signal</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Age</th></tr></thead>
        <tbody>{signals.length === 0 && <tr><td colSpan={8} className="px-4 py-12 text-center text-zinc-500">Belum ada sinyal whale. Masukkan root wallet berkualitas ke smart_wallets untuk mulai membangun graph.</td></tr>}
          {signals.map((signal) => <tr key={signal.id} className="border-t border-zinc-900 hover:bg-zinc-900/45">
            <td className="max-w-sm px-4 py-3"><p className="font-medium text-zinc-200">{signal.entity_label ?? signal.entity_root_address}</p><p className="break-all font-mono text-xs text-zinc-500">{signal.wallet_address}</p></td>
            <td className="px-4 py-3"><div className="flex items-center gap-2"><TokenAvatar imageUri={signal.image_uri} symbol={signal.symbol} size="sm" /><div><p className="font-semibold text-cyan-300">{signal.symbol ?? short(signal.token_mint)}</p><p className="font-mono text-xs text-zinc-600">{short(signal.token_mint)}</p></div></div></td>
            <td className="px-4 py-3 font-mono">{signal.amount_sol.toFixed(3)} SOL</td><td className="px-4 py-3">L{signal.hop_depth}</td><td className="px-4 py-3"><Score value={signal.funding_confidence} /></td><td className="px-4 py-3"><Score value={signal.signal_score} /></td>
            <td className="px-4 py-3"><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${signal.status === "qualified" ? "bg-emerald-400/10 text-emerald-300" : "bg-zinc-800 text-zinc-400"}`}>{signal.status}</span></td><td className="px-4 py-3 text-zinc-500">{age(signal.observed_at)}</td>
          </tr>)}</tbody>
      </table></div>
    </section>
    {trackerPanel && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Tracked wallet details" onMouseDown={(event) => { if (event.target === event.currentTarget) setTrackerPanel(false); }}>
      <div className="flex h-[88vh] w-full max-w-7xl flex-col overflow-hidden rounded-2xl border border-zinc-700 bg-zinc-950 shadow-2xl">
        <header className="flex items-center justify-between border-b border-zinc-800 px-5 py-4"><div><h2 className="text-lg font-semibold">Tracked entities</h2><p className="mt-0.5 text-sm text-zinc-500">{entities.length} root wallet sedang dipantau</p></div><button type="button" onClick={() => setTrackerPanel(false)} className="rounded-lg border border-zinc-700 px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-800">Tutup</button></header>
        <div className="grid min-h-0 flex-1 md:grid-cols-[380px_1fr]">
          <aside className="flex min-h-0 flex-col border-b border-zinc-800 md:border-b-0 md:border-r">
            <div className="p-3"><input value={trackerQuery} onChange={(event) => setTrackerQuery(event.target.value)} placeholder="Cari alamat atau label…" className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2.5 text-sm outline-none focus:border-cyan-500" /></div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">{filteredEntities.map((entity) => <button key={entity.id} type="button" onClick={() => void inspectEntity(entity.id)} className={`mb-1 w-full rounded-lg border p-3 text-left transition ${selectedEntity === entity.id ? "border-cyan-500/50 bg-cyan-400/10" : "border-transparent hover:border-zinc-800 hover:bg-zinc-900"}`}><div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-semibold text-zinc-200">{entity.label || "Unlabeled tracker"}</span><Score value={Number(entity.confidence)} /></div><p className="mt-1 break-all font-mono text-xs text-zinc-500">{entity.root_address}</p><p className="mt-2 text-xs text-zinc-500">{entity.member_count} wallet · {entity.funding_edge_count} funding edge · {entity.status}</p></button>)}{filteredEntities.length === 0 && <p className="p-4 text-center text-sm text-zinc-500">Tracker tidak ditemukan.</p>}</div>
          </aside>
          <main className="min-h-0 overflow-y-auto p-4 md:p-5">{loadingEntity ? <p className="text-sm text-zinc-500">Memuat detail tracker…</p> : !entityDetail ? <div className="flex h-full min-h-48 items-center justify-center text-center text-sm text-zinc-500">Pilih wallet untuk melihat sumber, transaksi,<br />token, dan jalur pendanaannya.</div> : <div className="space-y-5">
            <section><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs uppercase tracking-widest text-cyan-400">{entityDetail.entity.source}</p><h3 className="mt-1 text-xl font-semibold">{entityDetail.entity.label || "Unlabeled tracker"}</h3><p className="mt-2 break-all font-mono text-sm text-zinc-400">{entityDetail.entity.root_address}</p></div><span className="rounded-full bg-emerald-400/10 px-3 py-1 text-sm text-emerald-300">{entityDetail.entity.status}</span></div>
              <div className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4"><div className="rounded-lg bg-zinc-900 p-3"><p className="text-xs text-zinc-500">Confidence</p><p className="mt-1 font-mono text-lg">{Number(entityDetail.entity.confidence).toFixed(0)}</p></div><div className="rounded-lg bg-zinc-900 p-3"><p className="text-xs text-zinc-500">Members</p><p className="mt-1 font-mono text-lg">{entityDetail.entity.member_count}</p></div><div className="rounded-lg bg-zinc-900 p-3"><p className="text-xs text-zinc-500">GMGN trades</p><p className="mt-1 font-mono text-lg">{entityDetail.entity.gmgn_trade_count}</p></div><div className="rounded-lg bg-zinc-900 p-3"><p className="text-xs text-zinc-500">Funding edges</p><p className="mt-1 font-mono text-lg">{entityDetail.entity.funding_edge_count}</p></div></div>
            </section>
            <section><h4 className="mb-2 font-semibold">Wallet dalam entity</h4><div className="space-y-2">{entityDetail.members.map((member) => <div key={member.address} className="rounded-lg border border-zinc-800 p-3"><div className="flex items-center justify-between gap-3"><p className="break-all font-mono text-xs text-zinc-300">{member.address}</p><span className="shrink-0 rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-400">{member.role} · L{member.hop_depth}</span></div><p className="mt-1 text-xs text-zinc-500">Confidence {Number(member.confidence).toFixed(0)}</p></div>)}</div></section>
            <section><h4 className="mb-2 font-semibold">Transaksi Smart Money terbaru</h4><div className="overflow-x-auto rounded-lg border border-zinc-800"><table className="w-full min-w-[640px] text-sm"><thead className="bg-zinc-900 text-left text-xs text-zinc-500"><tr><th className="px-3 py-2">Token</th><th className="px-3 py-2">Side</th><th className="px-3 py-2">Value</th><th className="px-3 py-2">Price</th><th className="px-3 py-2">Waktu</th></tr></thead><tbody>{entityDetail.recent_trades.map((trade) => <tr key={`${trade.transaction_hash}-${trade.token_mint}-${trade.side}`} className="border-t border-zinc-800"><td className="px-3 py-2"><div className="flex items-center gap-2"><TokenAvatar imageUri={trade.image_uri} symbol={trade.symbol} size="sm" /><div><p className="font-semibold text-cyan-300">{trade.symbol || "Unknown"}</p><p className="max-w-64 break-all font-mono text-xs text-zinc-600">{trade.token_mint}</p></div></div></td><td className={`px-3 py-2 font-semibold ${trade.side === "buy" ? "text-emerald-300" : "text-red-300"}`}>{trade.side.toUpperCase()}</td><td className="px-3 py-2 font-mono">{trade.amount_usd === null ? "—" : `$${Number(trade.amount_usd).toFixed(2)}`}</td><td className="px-3 py-2 font-mono">{trade.price_usd === null ? "—" : usd(Number(trade.price_usd))}</td><td className="px-3 py-2 text-zinc-500">{new Date(trade.traded_at).toLocaleString("id-ID")}</td></tr>)}{entityDetail.recent_trades.length === 0 && <tr><td colSpan={5} className="px-3 py-8 text-center text-zinc-500">Belum ada transaksi GMGN untuk tracker ini.</td></tr>}</tbody></table></div></section>
            <section><h4 className="mb-2 font-semibold">Aktivitas on-chain terpantau</h4><div className="space-y-2">{entityDetail.recent_onchain_events.map((event) => <div key={event.tx_signature} className="rounded-lg border border-zinc-800 p-3"><div className="flex items-start justify-between gap-3"><div className="flex items-center gap-2"><TokenAvatar imageUri={event.image_uri} symbol={event.symbol} size="sm" /><div><p className="font-semibold text-cyan-300">{event.symbol || "Unknown token"}</p><p className="mt-1 break-all font-mono text-xs text-zinc-600">{event.token_mint}</p></div></div><span className={`shrink-0 text-sm font-semibold ${event.side === "buy" ? "text-emerald-300" : "text-red-300"}`}>{event.side.toUpperCase()} {Number(event.amount_sol).toFixed(4)} SOL</span></div><p className="mt-2 break-all font-mono text-xs text-zinc-500">Wallet: {event.wallet_address}</p></div>)}{entityDetail.recent_onchain_events.length === 0 && <p className="rounded-lg border border-zinc-800 p-4 text-sm text-zinc-500">Belum ada transaksi on-chain baru sejak wallet dipantau.</p>}</div></section>
            <section><h4 className="mb-2 font-semibold">Funding trail</h4>{entityDetail.funding_edges.length === 0 ? <p className="rounded-lg border border-zinc-800 p-4 text-sm text-zinc-500">Belum ada perpindahan SOL menuju wallet turunan.</p> : <div className="space-y-2">{entityDetail.funding_edges.map((edge) => <div key={`${edge.tx_signature}-${edge.target_address}`} className="rounded-lg border border-zinc-800 p-3 text-xs"><p className="break-all font-mono text-zinc-400">{edge.source_address}</p><p className="my-1 text-cyan-400">↓ {Number(edge.amount_sol).toFixed(4)} SOL · hop L{edge.hop_depth}</p><p className="break-all font-mono text-zinc-300">{edge.target_address}</p></div>)}</div>}</section>
          </div>}</main>
        </div>
      </div>
    </div>}
  </div>;
}
