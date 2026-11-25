import type { ArchitectureFacts } from '../../model/index.ts';
import { exactString } from '../folded.ts';
import type { CallSiteFact } from '../types.ts';
import { EVENT_FIRES, EVENT_LISTENS } from './patterns.ts';

/**
 * Where events are fired and heard, by hook name. A name that does not fold to one exact string is dropped rather
 * than guessed. A listener is its callback when that is code in the repo, otherwise the code that registered it.
 */
export function wordpressEvents(calls: readonly CallSiteFact[]): Pick<ArchitectureFacts, 'firedEvents' | 'heardEvents'> {
  const firedEvents: ArchitectureFacts['firedEvents'] = [];
  const heardEvents: ArchitectureFacts['heardEvents'] = [];
  for (const call of calls) {
    const fires = EVENT_FIRES.find((candidate) => candidate.pattern === call.pattern);
    if (fires) {
      const hook = exactString(call.args[fires.hookArg]);
      if (hook !== undefined) firedEvents.push({ hook, how: fires.how, callerId: call.callerId, location: call.location });
      continue;
    }
    const hook = exactString(call.args['0']);
    if (!EVENT_LISTENS.includes(call.pattern) || hook === undefined) continue;
    const callback = call.args['1'];
    heardEvents.push({ hook, listenerId: callback?.kind === 'element' ? callback.id : call.callerId, location: call.location });
  }
  return { firedEvents, heardEvents };
}
