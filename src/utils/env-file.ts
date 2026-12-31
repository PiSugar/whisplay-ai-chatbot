import dotenv from "dotenv";

/**
 * Format a KEY=VALUE line for .env. Plain values stay unquoted because shell scripts read some of
 * them. A value that dotenv would not read back unchanged, such as one with a #, gets quotes.
 * Throws when no kind of quotes keeps the value, so callers must format all lines before writing.
 */
export const formatEnvLine = (key: string, value: string): string => {
  const line = [
    `${key}=${value}`,
    `${key}="${value.replace(/\r/g, "\\r")}"`,
    `${key}='${value}'`,
    `${key}=\`${value}\``,
    // The extra lines end in a quote each, because an opening quote can pair up with a later line
  ].find((candidate) => dotenv.parse(`${candidate}\n#"\n#'\n#\``)[key] === value);
  if (line === undefined) {
    throw new Error(
      `${key} can't be stored in .env without losing part of its value, so .env was not changed. ` +
        "Remove the # or one kind of quotes (\", ' or `) from the value.",
    );
  }
  return line;
};
