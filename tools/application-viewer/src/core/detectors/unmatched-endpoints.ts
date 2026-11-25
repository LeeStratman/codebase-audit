import type { Element } from '../model/index.ts';
import type { IssueDetector, UnmatchedEndpointIssue } from './types.ts';

/**
 * Every REST call is matched to a registered route when the model is built; a call that matched nothing has its own
 * unregistered endpoint. A registered route with no calls may still be used from outside the repo (another site,
 * an app), so it is reported for a person to judge rather than as an error.
 */
export const unmatchedEndpointDetector: IssueDetector = {
  kind: 'unmatched-endpoint',
  detect(model) {
    return model.elements.flatMap((element): UnmatchedEndpointIssue[] => {
      if (element.kind !== 'endpoint' || !element.endpoint) return [];
      const calls = model.incoming(element.id).filter((relationship) => relationship.kind === 'calls-api');
      if (!element.endpoint.registered) {
        return [issue(element, 'call-without-route', `${element.name} is called but no register_rest_route() in the repo matches it`, calls.map((call) => call.id))];
      }
      return calls.length === 0 ? [issue(element, 'route-without-call', `${element.name} is registered but nothing in the repo calls it`, [])] : [];
    });
  },
};

function issue(element: Element, side: UnmatchedEndpointIssue['side'], message: string, relationshipIds: UnmatchedEndpointIssue['relationshipIds']): UnmatchedEndpointIssue {
  return { kind: 'unmatched-endpoint', id: `unmatched-endpoint:${element.id}`, side, elementId: element.id, message, relationshipIds };
}
