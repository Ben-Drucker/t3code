import { createContext, useContext } from "react";

/** The thread's current context limit in tokens, where the slider rests while Default is chosen. */
const ComposerContextLimitContext = createContext<number | null>(null);

export const ComposerContextLimitProvider = ComposerContextLimitContext.Provider;
export const useComposerContextLimit = () => useContext(ComposerContextLimitContext);

/** Whether the thread has turns, which fixes options an agent reads only when it launches. */
const ComposerThreadStartedContext = createContext(false);

export const ComposerThreadStartedProvider = ComposerThreadStartedContext.Provider;
export const useComposerThreadStarted = () => useContext(ComposerThreadStartedContext);
