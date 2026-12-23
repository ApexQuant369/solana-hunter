"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { Parameter, ParameterLogEntry } from "@solanahunter/shared";

export default function SettingsPage() {
  const [parameters, setParameters] = useState<Parameter[]>([]);
  const [log, setLog] = useState<ParameterLogEntry[]>([]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function load(): void {
    Promise.all([api.parameters(), api.parameterLog(100)])
      .then(([params, logRows]) => {
        setParameters(params);
        setLog(logRows);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }

  useEffect(load, []);

  async function save(param: Parameter): Promise<void> {
    const raw = edits[param.key];
    if (raw === undefined) return;

    let value: unknown;
    if (typeof param.value === "boolean") {
      value = raw === "true";
    } else {
      const num = Number(raw);
      if (Number.isNaN(num)) {
        window.alert("Nilai harus angka");
        return;
      }
      value = num;
    }

    setSavingKey(param.key);
    try {
      await api.patchParameter(param.key, value);
      setEdits((prev) => {
        const next = { ...prev };
        delete next[param.key];
        return next;
      });
      load();
    } catch (err) {
      window.alert(`Gagal simpan ${param.key}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingKey(null);
    }
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-lg font-semibold text-zinc-100">Settings</h1>
        <p className="text-sm text-zinc-500">Semua parameter trading. Setiap perubahan otomatis tercatat di parameter_log.</p>
      </div>

      {error && <div className="rounded-md border border-red-900 bg-red-950/50 px-3 py-2 text-sm text-red-300">{error}</div>}

      <div className="overflow-x-auto rounded-lg border border-zinc-800">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-800 bg-zinc-900/60 text-left text-xs uppercase tracking-wide text-zinc-500">
              <th className="px-3 py-2">Key</th>
              <th className="px-3 py-2">Value</th>
              <th className="px-3 py-2">Updated</th>
              <th className="px-3 py-2"></th>
            </tr>
          </thead>
          <tbody>
            {parameters.map((param) => {
              const editValue = edits[param.key] ?? String(param.value);
              const dirty = edits[param.key] !== undefined && edits[param.key] !== String(param.value);
              return (
                <tr key={param.key} className="border-b border-zinc-900">
                  <td className="px-3 py-2 font-mono text-xs text-zinc-300">{param.key}</td>
                  <td className="px-3 py-2">
                    {typeof param.value === "boolean" ? (
                      <select
                        value={editValue}
                        onChange={(e) => setEdits((prev) => ({ ...prev, [param.key]: e.target.value }))}
                        className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-200"
                      >
                        <option value="true">true</option>
                        <option value="false">false</option>
                      </select>
                    ) : (
                      <input
                        type="number"
                        step="any"
                        value={editValue}
                        onChange={(e) => setEdits((prev) => ({ ...prev, [param.key]: e.target.value }))}
                        className="w-32 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-200"
                      />
                    )}
                  </td>
                  <td className="px-3 py-2 text-xs text-zinc-500">{formatDateTime(param.updated_at)}</td>
                  <td className="px-3 py-2">
                    <button
                      onClick={() => save(param)}
                      disabled={!dirty || savingKey === param.key}
                      className="rounded bg-cyan-700 px-2 py-1 text-xs font-medium text-white transition-colors hover:bg-cyan-600 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                    >
                      {savingKey === param.key ? "..." : "Save"}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-zinc-300">Riwayat Parameter Log</h2>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-800 bg-zinc-900/60 text-left text-xs uppercase tracking-wide text-zinc-500">
                <th className="px-3 py-2">Waktu</th>
                <th className="px-3 py-2">Parameter</th>
                <th className="px-3 py-2">Lama</th>
                <th className="px-3 py-2">Baru</th>
                <th className="px-3 py-2">Via</th>
              </tr>
            </thead>
            <tbody>
              {log.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-3 py-8 text-center text-zinc-500">
                    Belum ada perubahan parameter.
                  </td>
                </tr>
              )}
              {log.map((entry) => (
                <tr key={entry.id} className="border-b border-zinc-900">
                  <td className="px-3 py-2 text-xs text-zinc-500">{formatDateTime(entry.ts)}</td>
                  <td className="px-3 py-2 font-mono text-xs text-zinc-300">{entry.param_name}</td>
                  <td className="px-3 py-2 text-zinc-400">{JSON.stringify(entry.old_value)}</td>
                  <td className="px-3 py-2 text-zinc-200">{JSON.stringify(entry.new_value)}</td>
                  <td className="px-3 py-2">
                    <span className="rounded bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">{entry.changed_via}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
