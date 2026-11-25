import { knownPrefix } from './folded.ts';
import type { FoldedValue } from './types.ts';

/** SDK packages that stand for a hosted service, so code using them is drawn as calling that service */
export const SERVICE_SDKS: Readonly<Record<string, string>> = {
  'stripe/stripe-php': 'Stripe', stripe: 'Stripe', '@stripe/stripe-js': 'Stripe',
  'mailchimp/marketing': 'Mailchimp', '@mailchimp/mailchimp_marketing': 'Mailchimp',
  'aws/aws-sdk-php': 'AWS', 'aws-sdk': 'AWS',
  'google/apiclient': 'Google APIs', googleapis: 'Google APIs',
  'twilio/sdk': 'Twilio', twilio: 'Twilio',
  'sendgrid/sendgrid': 'SendGrid', '@sendgrid/mail': 'SendGrid',
  'algolia/algoliasearch-client-php': 'Algolia', algoliasearch: 'Algolia',
  'sentry/sentry': 'Sentry', 'sentry/sdk': 'Sentry', '@sentry/browser': 'Sentry', '@sentry/react': 'Sentry',
  'paypal/paypal-checkout-sdk': 'PayPal', '@paypal/paypal-js': 'PayPal',
  'salesforce/salesforce-php': 'Salesforce', jsforce: 'Salesforce',
};

/** The host of an absolute http(s) URL whose start is known, e.g. `https://api.example.com/v1/${id}` */
export function hostOf(value: FoldedValue | undefined): string | undefined {
  return /^https?:\/\/([^/?#:]+)/i.exec(knownPrefix(value) ?? '')?.[1]?.toLowerCase();
}
