export function speechParts(markdown: string): string[] {
  const text = markdown.replace(/<!--[\s\S]*?-->/g, '').replace(/```[\s\S]*?```/g, ' Code example is available in the transcript. ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/\\[([]|\\[)\]]|\$\$/g, '').replace(/\\(?:text|mathrm|mathbf)\{([^{}]*)\}/g, '$1')
    .replace(/_\{([^{}]*)\}/g, ' $1').replace(/_([a-zA-Z])/g, ' $1')
    .replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, ' $1 divided by $2 ')
    .replace(/\\(?:times|cdot)\b/g, ' times ').replace(/\\eta\b/g, ' efficiency ')
    .replace(/\\rho\b/g, ' density ').replace(/\\approx\b/g, ' approximately ')
    .replace(/\\[,;!]/g, ' ').replace(/\^\{?2\}?/g, ' squared ').replace(/\^\{?3\}?/g, ' cubed ')
    .replace(/\*\*|__|`/g, '').trim();
  const parts: string[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 4000, text.length);
    if (end < text.length) {
      const boundary = text.lastIndexOf(' ', end);
      if (boundary > start) end = boundary;
    }
    parts.push(text.slice(start, end).trim()); start = end;
  }
  return parts.filter(Boolean);
}
