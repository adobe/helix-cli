/*
 * Copyright 2026 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */
import path from 'path';
import { constants } from 'fs';
import { access, stat } from 'fs/promises';

const AGENTS = [
  { id: 'copilot', name: 'GitHub Copilot', command: 'copilot' },
  { id: 'gemini', name: 'Gemini CLI', command: 'gemini' },
  { id: 'opencode', name: 'OpenCode', command: 'opencode' },
];

export const ACP_COMMANDS = {
  copilot: ['copilot', '--acp'],
  gemini: ['gemini', '--experimental-acp'],
  opencode: ['opencode', 'acp'],
};

// Agents whose ACP session IDs are saved by the CLI and can be resumed interactively.
export const RESUME_COMMANDS = {
  copilot: (sessionId) => ['copilot', '--resume', sessionId],
  opencode: (sessionId) => ['opencode', '--session', sessionId],
};

/**
 * Detects supported CLIs on the server's PATH without executing them or reading credentials.
 */
export default async function discoverAgents({
  searchPath = process.env.PATH || '',
  platform = process.platform,
  pathExt = process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD',
} = {}) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path;
  const directories = [...new Set(searchPath.split(windows ? ';' : path.delimiter))]
    .filter((directory) => paths.isAbsolute(directory));
  const extensions = windows ? ['', ...pathExt.toLowerCase().split(';').filter(Boolean)] : [''];
  return Promise.all(AGENTS.map(async (agent) => {
    const candidates = directories.flatMap((directory) => extensions
      .map((extension) => paths.join(directory, `${agent.command}${extension}`)));
    const matches = await Promise.all(candidates.map(async (file) => {
      try {
        await access(file, windows ? constants.F_OK : constants.X_OK);
        return (await stat(file)).isFile();
      } catch {
        return false;
      }
    }));
    return {
      ...agent, installed: matches.some(Boolean), connectable: Boolean(ACP_COMMANDS[agent.id]),
    };
  }));
}
