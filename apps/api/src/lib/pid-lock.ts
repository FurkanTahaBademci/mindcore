import { readFileSync, rmSync, writeFileSync } from "node:fs";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Süreç kilidi: dosyadaki süreç yaşıyorsa hata, ölmüşse kilit devralınır. Dönen işlev kilidi bırakır. */
export function acquireLock(path: string): () => void {
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(path, String(process.pid), { flag: "wx" });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST" || attempt > 0) throw err;
      const pid = Number(readFileSync(path, "utf8"));
      if (pid > 0 && pid !== process.pid && alive(pid)) {
        throw new Error(`Yerel sunucu bu veri klasörüyle zaten çalışıyor (süreç ${pid}).`);
      }
      rmSync(path, { force: true });
    }
  }
  const release = () => rmSync(path, { force: true });
  process.once("exit", release);
  return release;
}
