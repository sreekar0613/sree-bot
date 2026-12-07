export async function handleMessage(text: string, chatId: string): Promise<string> {
  return `echo: ${text}`;
}
