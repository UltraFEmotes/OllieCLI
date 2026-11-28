export interface SessionExit {
  sessionId: string;
  preview: boolean;
}

export function resumeCommand(session: SessionExit): string {
  return `olliecli resume ${session.sessionId}${session.preview ? ' --demo' : ''}`;
}

export function savedSessionSummary(session: SessionExit): string {
  return `\nSession saved: ${session.sessionId}\nResume: ${resumeCommand(session)}\n`;
}
