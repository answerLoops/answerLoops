export function githubConnectionError(code: string | null): string | null {
  switch (code) {
    case null:
      return null
    case 'no_repositories':
      return 'GitHub gave answerLoops access to zero repositories. Connect again and select at least one repository.'
    case 'repo_already_connected':
      return 'The selected repositories are already connected to another workspace. Connect again and choose a different repository.'
    case 'installation_not_accessible':
      return 'Connect again with a GitHub account that can access the installation.'
    case 'server_misconfigured':
      return 'GitHub connections are currently unavailable. Contact support for help.'
    default:
      return 'We couldn’t finish connecting to GitHub. Try connecting again.'
  }
}
