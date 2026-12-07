/** Lector de volcados de phpMyAdmin/MySQL (INSERT con varias filas): devuelve las tablas pedidas como filas de objetos. */
import { readFileSync } from "node:fs";

export type Row = Record<string, string | number | null>;

export function readTables(file: string, want: string[]): Record<string, Row[]> {
  const src = readFileSync(file, "utf8");
  const out: Record<string, Row[]> = {};
  const re = /^INSERT INTO `([^`]+)` \(([^)]*)\) VALUES\s*$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const table = m[1]!;
    if (!want.includes(table)) continue;
    const names = m[2]!.split(",").map((c) => c.trim().replace(/`/g, ""));
    let i = re.lastIndex;
    const rows = (out[table] ??= []);
    for (;;) {
      while (src[i] === "\n" || src[i] === "\r" || src[i] === ",") i++;
      if (src[i] === ";") { i++; break; }
      if (src[i] !== "(") throw new Error(`Formato inesperado en ${table}: ${src.slice(i, i + 40)}`);
      i++;
      const vals: (string | number | null)[] = [];
      for (;;) {
        while (src[i] === " ") i++;
        let v: string | number | null;
        if (src[i] === "'") {
          i++;
          let s = "";
          for (;;) {
            const c = src[i++]!;
            if (c === "\\") { const n = src[i++]!; s += n === "n" ? "\n" : n === "r" ? "\r" : n === "t" ? "\t" : n === "0" ? "\0" : n; }
            else if (c === "'") { if (src[i] === "'") { s += "'"; i++; } else break; }
            else s += c;
          }
          v = s;
        } else {
          let j = i;
          while (src[j] !== "," && src[j] !== ")") j++;
          const t = src.slice(i, j).trim();
          i = j;
          v = t === "NULL" ? null : Number.isNaN(Number(t)) ? t : Number(t);
        }
        vals.push(v);
        if (src[i] === ",") { i++; continue; }
        if (src[i] === ")") { i++; break; }
      }
      rows.push(Object.fromEntries(names.map((n, k) => [n, vals[k] ?? null])));
    }
    re.lastIndex = i;
  }
  return out;
}

