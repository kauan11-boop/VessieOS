import express from 'express';
import { pipeline } from '@huggingface/transformers';

const app = express();
app.use(express.json({ limit: '512kb' }));

const model = process.env.AI_MODEL || 'Xenova/flan-t5-small';
let generator;

app.get('/health', (_req, res) => res.json({ status: generator ? 'ready' : 'loading', model }));

app.post('/generate', async (req, res) => {
  const prompt = String(req.body?.prompt || '').trim().slice(0, 2000);
  if (!prompt) return res.status(400).json({ error: 'Prompt vazio.' });
  try {
    generator ||= await pipeline('text2text-generation', model);
    const output = await generator(prompt, {
      max_new_tokens: Math.min(Math.max(Number(req.body?.maxTokens || 128), 16), 512),
    });
    res.json({ text: output?.[0]?.generated_text || '', model });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.listen(Number(process.env.PORT || 3002), () => console.log(`AI service listening with ${model}`));
