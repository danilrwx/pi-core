import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ensure, snapshot } from './rules.ts';

type Files = Record<string, string>;

export function capture(directory: string): { files: Files; base_ref: string } {
  const files: Files = Object.create(null);
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let size = 0;
  function walk(dir: string, prefix: string): void {
    ensure(lstatSync(dir).isDirectory(), 'expected an isolated directory');
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const info = lstatSync(path);
      ensure(name !== '.git' && !info.isSymbolicLink(), 'links and Git metadata unsupported');
      if (info.isDirectory()) {
        walk(path, prefix + name + '/');
        continue;
      }
      ensure(info.isFile() && !(info.mode & 0o111) && info.nlink === 1, 'only plain text files supported');
      size += info.size;
      ensure(size <= 65536, 'bundle too large');
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const opened = fstatSync(fd);
        ensure(opened.dev === info.dev && opened.ino === info.ino, 'workspace changed');
        const content = readFileSync(fd);
        ensure(content.length === info.size, 'workspace changed');
        files[prefix + name] = decoder.decode(content);
      } finally { closeSync(fd); }
    }
  }
  walk(directory, '');
  return {files, base_ref: snapshot(files)};
}

export function exportSnapshot(s: { files: Files; candidate_ref: string }, destination: string): void {
  ensure(s.candidate_ref === snapshot(s.files), 'no matching text snapshot');
  mkdirSync(destination, {mode: 0o700});
  for (const [name, content] of Object.entries(s.files)) {
    const path = join(destination, name);
    mkdirSync(dirname(path), {recursive: true, mode: 0o700});
    writeFileSync(path, content, {flag: 'wx', mode: 0o600});
  }
  ensure(capture(destination).base_ref === s.candidate_ref, 'export mismatch');
}
