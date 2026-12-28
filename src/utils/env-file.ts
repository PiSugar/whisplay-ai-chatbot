import dotenv from "dotenv";

/**
 * Format a KEY=VALUE line for .env. Plain values stay unquoted because shell scripts read some of
 * them. A value that dotenv would not read back unchanged, such as one with a #, gets quotes.
 */
export const formatEnvLine = (key: string, value: string): string => {
  const plainLine = `${key}=${value}`;
  const lines = [plainLine, ...['"', "'", "`"].map((quote) => `${key}=${quote}${value}${quote}`)];
  return lines.find((line) => dotenv.parse(line)[key] === value) ?? plainLine;
};
