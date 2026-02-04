/**
 * Meeting Chief Lite - Search Tool
 * Semantic and keyword search across meeting transcripts
 */

import { z } from 'zod';
import { semanticSearch, keywordSearch, searchWithContext, getMeetingChunks } from '../lib/search.js';

export const searchToolSchema = z.object({
  query: z.string().describe('Search query - what to search for in meeting transcripts'),
  mode: z.enum(['semantic', 'keyword', 'context']).optional().default('semantic').describe(
    'Search mode: semantic (AI similarity), keyword (exact match), context (semantic with surrounding chunks)'
  ),
  limit: z.number().optional().default(10).describe('Maximum results to return'),
  after: z.string().optional().describe('Filter meetings after this date (YYYY-MM-DD)'),
  before: z.string().optional().describe('Filter meetings before this date (YYYY-MM-DD)'),
  speaker: z.string().optional().describe('Filter by speaker name'),
  context_chunks: z.number().optional().default(2).describe('Number of surrounding chunks to include (for context mode)'),
});

export type SearchToolInput = z.infer<typeof searchToolSchema>;

export async function searchTool(input: SearchToolInput): Promise<string> {
  const { query, mode, limit, after, before, speaker, context_chunks } = input;

  if (!query || query.trim().length === 0) {
    return JSON.stringify({ error: 'Search query is required' });
  }

  const options = { limit, after, before, speaker };

  try {
    let results;

    switch (mode) {
      case 'keyword':
        results = keywordSearch(query, options);
        break;
      case 'context':
        results = await searchWithContext(query, context_chunks, options);
        break;
      case 'semantic':
      default:
        results = await semanticSearch(query, options);
        break;
    }

    if (results.results.length === 0) {
      return JSON.stringify({
        message: `No results found for "${query}"`,
        query,
        mode,
        results: [],
        total: 0,
        suggestions: [
          'Try different keywords',
          'Use keyword mode for exact matches',
          'Check if embeddings are generated (meetings stats)',
        ],
      });
    }

    return JSON.stringify({
      query,
      mode,
      results: results.results.map(r => ({
        meeting_id: r.meeting_id,
        meeting_title: r.meeting_title,
        date: r.date,
        speaker: r.speaker,
        content: r.chunk,
        relevance: r.relevance,
      })),
      total: results.total,
      returned: results.results.length,
    });

  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return JSON.stringify({ 
      error: `Search failed: ${message}`,
      query,
      mode,
    });
  }
}

export const searchToolDefinition = {
  name: 'search',
  description: 'Search meeting transcripts. Supports semantic search (AI similarity), keyword search (exact match), and context search (includes surrounding transcript). Returns matching chunks with source citations.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      query: {
        type: 'string',
        description: 'Search query - what to search for in meeting transcripts',
      },
      mode: {
        type: 'string',
        enum: ['semantic', 'keyword', 'context'],
        description: 'Search mode: semantic (default), keyword, or context',
      },
      limit: {
        type: 'number',
        description: 'Maximum results to return (default: 10)',
      },
      after: {
        type: 'string',
        description: 'Filter meetings after this date (YYYY-MM-DD)',
      },
      before: {
        type: 'string',
        description: 'Filter meetings before this date (YYYY-MM-DD)',
      },
      speaker: {
        type: 'string',
        description: 'Filter by speaker name',
      },
      context_chunks: {
        type: 'number',
        description: 'Surrounding chunks to include in context mode (default: 2)',
      },
    },
    required: ['query'],
  },
};
