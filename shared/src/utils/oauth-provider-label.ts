import type { OAuthProviderFlag } from '../constants/oauth-provider-flags.constants';

const PROVIDER_LABELS: Record<OAuthProviderFlag['provider'], string> = {
  google: 'Google',
  facebook: 'Facebook',
  vk: 'VK'
};

/** The brand name of a sign-in provider, or its id when it has no name here. */
export function oauthProviderLabel(provider: string): string {
  return Object.hasOwn(PROVIDER_LABELS, provider)
    ? PROVIDER_LABELS[provider as keyof typeof PROVIDER_LABELS]
    : provider;
}
