import { describe, expect, it } from 'vitest';
import { MAX_LEXICAL_TERMS, lexicalTerms } from './lexicalTerms.js';

describe('lexicalTerms', () => {
  it('splits a question into its content words', () => {
    expect(lexicalTerms('What did we decide about the Q3 budget?')).toEqual([
      'decide',
      'q3',
      'budget',
    ]);
  });

  it('keeps letters outside ASCII and drops repeats', () => {
    expect(lexicalTerms('Café café, Straße!')).toEqual(['café', 'straße']);
  });

  it('keeps the stopwords of a query made of nothing else', () => {
    expect(lexicalTerms('what is it')).toEqual(['what', 'is', 'it']);
  });

  it('returns nothing for punctuation alone', () => {
    expect(lexicalTerms('?! --')).toEqual([]);
  });

  it('caps how many terms a query adds', () => {
    const words = Array.from({ length: 40 }, (_, i) => `word${String(i)}`).join(' ');
    expect(lexicalTerms(words)).toHaveLength(MAX_LEXICAL_TERMS);
  });
});
