// Genre cache kept in a JSON file (Node server).

import fs from 'node:fs';
import path from 'node:path';

export function fileStore(file) {
  let data = {};
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    data = {};
  }
  let timer = null;
  return {
    async load(keys) {
      return Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]]));
    },
    async save(entries) {
      Object.assign(data, entries);
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFile(file, JSON.stringify(data), () => {});
      }, 2000);
    },
  };
}
