export declare function handleGitHubAuth(
  req: Request,
  options?: { mount?: string; clientId?: string; fetch?: typeof fetch },
): Promise<Response | null>;
