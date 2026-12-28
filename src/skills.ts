import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export function claudeSkillDirs(worktreePath: string): string[] {
  return [join(homedir(), ".claude", "skills"), join(worktreePath, ".claude", "skills")];
}

export function codexSkillDirs(worktreePath: string): string[] {
  return [join(homedir(), ".agents", "skills"), join(worktreePath, ".agents", "skills")];
}

/** The skill's SKILL.md in the first of these folders that has it. */
export async function findSkill(dirs: string[], name: string): Promise<string | undefined> {
  for (const dir of dirs) {
    const file = join(dir, name, "SKILL.md");
    try {
      await stat(file);
      return file;
    } catch {
      // Not in this folder.
    }
  }
  return undefined;
}

/** Plugin-provided skills are not enumerated; those can still be typed in. */
export async function listSkills(dirs: string[]): Promise<string[]> {
  const names = new Set<string>();
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (await findSkill([dir], entry)) {
        names.add(entry);
      }
    }
  }
  return [...names].sort();
}
