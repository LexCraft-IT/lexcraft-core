import type { ZodError } from 'zod';

/**
 * What an answer and a log line say of one violation: zod's message, except for a key the schema does not know.
 * Zod names such a key in its message (`Unrecognized key: "…"`), and a key's name is text the caller chose: it may
 * be anything, a client's name included, and it would be answered back and written on stderr. The message keeps what
 * went wrong and drops the name; a schema that gives its own message for it keeps that message.
 *
 * Every place that turns a zod issue into text for an answer, a refusal's reason or a log line reads the message
 * through here, never `issue.message` itself. Pure: it loads nothing but zod's types, so a schema or a script may use it.
 */
export function issueMessage(issue: ZodError['issues'][number]): string {
  if (issue.code === 'unrecognized_keys' && /^Unrecognized keys?: /.test(issue.message)) {
    return issue.keys.length === 1 ? 'Unrecognized key' : 'Unrecognized keys';
  }
  return issue.message;
}
