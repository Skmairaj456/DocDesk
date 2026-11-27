// Options the bot offers ("1. Book appointment", a doctor, a time slot), and how they are shown
// on providers with tight label limits. Pure functions: shared by the outbox and the webhooks.

export type Option = { id: string; title: string; description?: string };

export function clip(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// The options as numbered text, for providers or menus that cannot use buttons or lists.
export function numberedBody(body: string, options: Option[] | null) {
  if (!options?.length) return body;
  return `${body}\n\n${options.map((option, index) => `${index + 1}. ${option.title}${option.description ? ` – ${option.description}` : ""}`).join("\n")}\n\nReply with a number.`;
}

// Button and list labels the patient sees, clipped to `max` characters and kept distinct, so a
// tapped label always maps back to exactly one option. Duplicates get " 2", " 3", … appended.
export function shortLabels(options: Option[], max: number): string[] {
  const used = new Set<string>();
  return options.map((option) => {
    const title = option.title.trim();
    let label = clip(title, max);
    for (let n = 2; used.has(label.toLowerCase()); n += 1) {
      label = `${clip(title, max - String(n).length - 1)} ${n}`;
    }
    used.add(label.toLowerCase());
    return label;
  });
}

// Which option a tapped button or list row stands for. Providers such as WATI return the
// label text, not an id, so match it against the labels that were sent (or the full titles).
export function resolveOptionId(reply: string, options: Option[], max: number): string | undefined {
  const wanted = reply.trim().toLowerCase();
  if (!wanted) return undefined;
  const labels = shortLabels(options, max);
  const index = labels.findIndex((label) => label.toLowerCase() === wanted);
  if (index >= 0) return options[index].id;
  return options.find((option) => option.title.trim().toLowerCase() === wanted)?.id;
}
