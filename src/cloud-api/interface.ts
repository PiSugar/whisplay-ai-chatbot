import { Message } from "../type";

export type RecognizeAudioFunction = (audioPath: string) => Promise<any>;
export type ChatWithLLMStreamFunction<TFollowUp = undefined> = (
  inputMessages: Message[],
  partialCallback: (partialAnswer: string) => void,
  endCallBack: () => void,
  partialThinkingCallback?: (partialThinking: string) => void,
  invokeFunctionCallback?: (functionName: string, result?: string) => void,
  /** Tool-calling rounds already completed for the current user turn. Defaults to 0. */
  toolCallRounds?: number,
  /** Provider-specific state retained across tool requests within the same turn. */
  followUpState?: TFollowUp,
) => Promise<any>;
export type SummaryTextWithLLMFunction = (text: string, promptPrefix: string) => Promise<string>;
export type ResetChatHistoryFunction = () => void;
export type TTSProcessorFunction = (text: string) => Promise<any>;


export interface VectorDBClass {
  getCollections(): Promise<string[]>;
  getCollection(collectionName: string): Promise<any>;
  deleteCollection(collectionName: string): Promise<void>;
  createCollection(
    collectionName: string,
    vectorSize: number,
    distance: "Cosine" | "Dot" | "Euclid"
  ): Promise<void>;
  upsertPoints(
    collectionName: string,
    points: Array<{
      id: number | string;
      vector: number[];
      payload?: Record<string, any>;
    }>
  ): Promise<void>;
  search(
    collectionName: string,
    queryVector: number[],
    limit: number,
    filter?: any
  ): Promise<any>;
  retrieve(collectionName: string, ids: Array<number | string>): Promise<any>;
  scroll(
    collectionName: string,
    limit: number,
    filter?: any,
    offset?: number | string | null,
    withPayload?: boolean
  ): Promise<any>;
  deletePointsByFilter(collectionName: string, filter: any): Promise<void>;
}