import { isLocalDev } from './project-url';

type WebhookSecretFields = 'webhookSecretEnc' | 'webhookSecretIv' | 'webhookSecretTag';

/**
 * Removes the stored webhook secret from a project before it is sent to a
 * browser. It is encrypted, but the ciphertext is still a credential at rest:
 * anyone who also obtains ENV_ENCRYPTION_KEY can forge push webhooks with it,
 * and the dashboard never needs it.
 */
export function toPublicProject<T extends Partial<Record<WebhookSecretFields, unknown>>>(
  project: T,
): Omit<T, WebhookSecretFields> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { webhookSecretEnc, webhookSecretIv, webhookSecretTag, ...rest } = project;
  return rest;
}

type WithPort = { containerPort: number | null };

/**
 * Clears a deployment's host port before it is sent to a non-admin browser.
 * Only local development needs it, for links straight to localhost:{port};
 * elsewhere sites are reached by subdomain. Admin routes keep it.
 */
export function toPublicDeployment<T extends WithPort>(deployment: T): T {
  return isLocalDev() ? deployment : { ...deployment, containerPort: null };
}

/** toPublicDeployment for a project's deployments and the live one. */
export function withPublicDeployments<T extends { deployments: WithPort[]; liveDeployment: WithPort | null }>(project: T): T {
  return {
    ...project,
    deployments: project.deployments.map(toPublicDeployment),
    liveDeployment: project.liveDeployment && toPublicDeployment(project.liveDeployment),
  };
}
