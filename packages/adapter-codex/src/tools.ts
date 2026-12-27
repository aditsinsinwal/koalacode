/**
 * KC-221. Codex tool classification and confirmed outcomes.
 * Purity: pure. Reads only arguments and uses the supplied path resolver.
 */
import {
  type Classification,
  classify,
  isObject,
  located,
  type Place,
} from '@koalacode/adapter-shared';

export const own = 'mcp__koalacode__';
const reads = [
  'room_status',
  'room_brief',
  'approval_status',
  'read_handoffs',
  'list_events',
  'list_tasks',
  'list_decisions',
];

export function runsCli(command: string) {
  return /(?:^|[\s/;&|()`<>])(?:koala|koalacode)(?:\.exe)?(?=$|[\s;&|()`<>])/i.test(
    command.replace(/\\\r?\n/g, '').replace(/['"\\]/g, ''),
  );
}

export function describeTool(
  name: string,
  input: Record<string, unknown>,
  place: Place,
): Classification {
  if (name.startsWith(own) && reads.includes(name.slice(own.length)))
    return located('read', [], null);
  if (name !== 'apply_patch') return classify(name, input, place);
  const patch = input['command'];
  if (typeof patch !== 'string') throw new Error('patch');
  const paths = [];
  let deletion = false;
  for (const line of patch.split(/\r?\n/)) {
    const match = /^\*\*\* (Add File|Delete File|Update File|Move to): (.+)$/.exec(line);
    if (!match?.[2]) continue;
    const remove = match[1] === 'Delete File';
    deletion ||= remove;
    paths.push(place(match[2], !remove));
    if (paths.length > 200) throw new Error('patch');
  }
  if (!paths.length) throw new Error('patch');
  return located('write', paths, deletion ? 'delete-files' : null);
}

export function outcome(name: string, response: unknown) {
  if (!isObject(response)) return;
  const exit = response['exit_code'];
  if (name === 'Bash' && typeof exit === 'number' && Number.isSafeInteger(exit) && exit >= 0)
    return exit === 0 ? 'tool.completed' : 'tool.failed';
  if (/^mcp__.+__.+$/.test(name) && typeof response['isError'] === 'boolean')
    return response['isError'] ? 'tool.failed' : 'tool.completed';
  return;
}
