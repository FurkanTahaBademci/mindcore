/** Terminal çıktısı: --quiet'te yalnız hatalar; ilerleme yalnız TTY'de tek satırda güncellenir. */
import { createInterface } from "node:readline/promises";
import { formatBytes } from "./status.ts";

export interface Ui {
  quiet: boolean;
  interactive: boolean;
  info(msg: string): void;
  warn(msg: string): void;
  /** Komutun asıl sonucu (quiet'te de basılmaz). */
  result(msg: string): void;
  progress(label: string, done: number, total?: number): void;
  endProgress(): void;
  choose(question: string, options: string[]): Promise<number>;
}

export function createUi(quiet: boolean): Ui {
  const tty = Boolean(process.stderr.isTTY);
  const interactive = !quiet && Boolean(process.stdin.isTTY && process.stdout.isTTY);
  let lastDraw = 0;
  let drawing = false;
  return {
    quiet,
    interactive,
    info: (m) => {
      if (!quiet) process.stderr.write(`${m}\n`);
    },
    warn: (m) => {
      if (!quiet) process.stderr.write(`Uyarı: ${m}\n`);
    },
    result: (m) => {
      if (!quiet) process.stdout.write(`${m}\n`);
    },
    progress(label, done, total) {
      if (quiet || !tty) return;
      const now = Date.now();
      if (now - lastDraw < 100 && (total === undefined || done < total)) return;
      lastDraw = now;
      drawing = true;
      const amount = total ? `${formatBytes(done)} / ${formatBytes(total)}  ${Math.floor((done / total) * 100)}%` : formatBytes(done);
      process.stderr.write(`\r\x1b[2K${label}: ${amount}`);
    },
    endProgress() {
      if (drawing) process.stderr.write("\n");
      drawing = false;
      lastDraw = 0;
    },
    async choose(question, options) {
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      try {
        process.stderr.write(`${question}\n`);
        options.forEach((o, i) => process.stderr.write(`  ${i + 1}) ${o}\n`));
        for (;;) {
          const answer = (await rl.question("Seçim (numara): ")).trim();
          const n = Number(answer);
          if (Number.isInteger(n) && n >= 1 && n <= options.length) return n - 1;
          process.stderr.write("Geçersiz seçim.\n");
        }
      } finally {
        rl.close();
      }
    },
  };
}
