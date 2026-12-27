import { ToolReturnTag } from "../type";

export const extractToolResponse = (content: string): string => {
  if (content.startsWith(ToolReturnTag.Response)) {
    return content.slice(ToolReturnTag.Response.length).trim();
  }
  return content;
};

export const stimulateStreamResponse = async ({
  content,
  partialCallback,
  endResolve,
  endCallback,
  shouldStop,
}: {
  content: string;
  partialCallback: (chunk: string) => void;
  endResolve: () => void;
  endCallback: () => void;
  // Checked before each chunk, so an interrupted turn delivers no more text.
  shouldStop?: () => boolean;
}) => {
  const words = content.split(" ");
  for (let index = 0; index < words.length; index += 5) {
    if (index > 0) await new Promise(resolve => setTimeout(resolve, 1000));
    if (shouldStop?.()) break;
    const chunk = words.slice(index, index + 5).join(" ");
    partialCallback(index === 0 ? chunk : " " + chunk);
  }
  endResolve();
  endCallback();
};
