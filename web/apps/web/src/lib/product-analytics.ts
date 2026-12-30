export const DEFAULT_CLARITY_PROJECT_ID = ''

export function cloudflareWebAnalyticsToken(): string {
  return ''
}

export function clarityProjectId(): string {
  return ''
}

export function installCloudflareWebAnalytics(_doc?: Document): void {
  // Telemetry disabled in self-hosted build.
}

export function installPlanetMemberClarity(_userId: string, _doc?: Document, _win?: Window): void {
  // Third-party session recording disabled in self-hosted build.
}
