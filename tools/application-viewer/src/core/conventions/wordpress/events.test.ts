import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { concat, element, expression, fact, str } from '../test-support/facts.ts';
import { wordpressEvents } from './events.ts';
import { ADD_ACTION, ADD_FILTER, EVENT_FIRES, REST_ROUTE } from './patterns.ts';

const fires = (name: string) => EVENT_FIRES.find((candidate) => candidate.pattern.callee.name === name)!.pattern;
const NOTIFY = 'php:acme/inc/notify.php#Acme\\Notify::send';

describe('wordpressEvents', () => {
  it('records an action fired by name, with the code that fires it', () => {
    const { firedEvents } = wordpressEvents([fact(fires('do_action'), { '0': str('acme_saved') }, 'acme/inc/save.php', 'php:acme/inc/save.php#save', 7)]);

    assert.deepEqual(firedEvents.map(({ hook, how, callerId, location }) => [hook, how, callerId, location.startLine]), [['acme_saved', 'action', 'php:acme/inc/save.php#save', 7]]);
  });

  it('tells actions, filters and scheduled events apart', () => {
    const { firedEvents } = wordpressEvents([
      fact(fires('apply_filters'), { '0': str('acme_price') }),
      fact(fires('wp_schedule_event'), { '2': str('acme_daily') }),
      fact(fires('wp_schedule_single_event'), { '1': str('acme_retry') }),
      fact(fires('do_action_ref_array'), { '0': str('acme_bulk') }),
    ]);

    assert.deepEqual(firedEvents.map(({ hook, how }) => [hook, how]), [['acme_price', 'filter'], ['acme_daily', 'scheduled'], ['acme_retry', 'scheduled'], ['acme_bulk', 'action']]);
  });

  it('drops an event whose name is only known at run time', () => {
    const { firedEvents } = wordpressEvents([fact(fires('do_action'), { '0': concat(str('acme_'), expression('$type')) })]);

    assert.deepEqual(firedEvents, []);
  });

  it('records a listener as the callback it adds', () => {
    const { heardEvents } = wordpressEvents([fact(ADD_ACTION, { '0': str('acme_saved'), '1': element(NOTIFY) })]);

    assert.deepEqual(heardEvents.map(({ hook, listenerId }) => [hook, listenerId]), [['acme_saved', NOTIFY]]);
  });

  it('records a filter listener the same way', () => {
    const { heardEvents } = wordpressEvents([fact(ADD_FILTER, { '0': str('acme_price'), '1': element(NOTIFY) })]);

    assert.deepEqual(heardEvents.map(({ hook }) => hook), ['acme_price']);
  });

  it('records the registering code as the listener when the callback is a closure', () => {
    const { heardEvents } = wordpressEvents([fact(ADD_ACTION, { '0': str('acme_saved'), '1': expression('function () {}') }, 'acme/acme.php', 'php:acme/acme.php#boot')]);

    assert.deepEqual(heardEvents.map(({ listenerId }) => listenerId), ['php:acme/acme.php#boot']);
  });

  it('ignores calls that neither fire nor listen', () => {
    assert.deepEqual(wordpressEvents([fact(REST_ROUTE, { '0': str('acme/v1'), '1': str('/items') })]), { firedEvents: [], heardEvents: [] });
  });
});
