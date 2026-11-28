import { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { safeText } from '../text.js';
import type { Question } from '../types.js';
import { Clickable } from './clickable.js';
import { theme as t } from './theme.js';

interface Draft { picked: number[]; custom: string }

/**
 * Answers one or more questions from the agent. Each question has its options plus "Type something else".
 * Answering moves to the next unanswered question; the last answer submits. Esc dismisses all.
 */
export function QuestionPanel({ questions, height, onDone }: { questions: Question[]; height: number; onDone: (answers: string[] | undefined) => void }) {
  const [current, setCurrent] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [typing, setTyping] = useState(false);
  const [drafts, setDrafts] = useState<Draft[]>(() => questions.map(() => ({ picked: [], custom: '' })));
  const [answered, setAnswered] = useState<boolean[]>(() => questions.map(() => false));
  const question = questions[current]!;
  const otherIndex = question.options.length;
  const draft = drafts[current]!;

  const answerText = (index: number) => {
    const item = drafts[index]!;
    const labels = item.picked.map(choice => questions[index]!.options[choice]!.label);
    return [...labels, ...item.custom.trim() ? [item.custom.trim()] : []].join(', ');
  };

  function goTo(index: number) { setCurrent(index); setCursor(0); setTyping(false); }

  function finish(index: number, nextDrafts = drafts) {
    const nextAnswered = answered.map((value, position) => position === index ? true : value);
    setAnswered(nextAnswered);
    const remaining = questions.findIndex((_item, position) => !nextAnswered[position] && position > index);
    const earlier = nextAnswered.indexOf(false);
    if (remaining >= 0) goTo(remaining);
    else if (earlier >= 0) goTo(earlier);
    else onDone(questions.map((_item, position) => {
      const item = nextDrafts[position]!;
      return [...item.picked.map(choice => questions[position]!.options[choice]!.label), ...item.custom.trim() ? [item.custom.trim()] : []].join(', ');
    }));
  }

  function update(change: (item: Draft) => Draft): Draft[] {
    const next = drafts.map((item, position) => position === current ? change(item) : item);
    setDrafts(next);
    return next;
  }

  function choose(index: number) {
    if (index === otherIndex) { setCursor(index); setTyping(true); return; }
    if (question.multiSelect) { update(item => ({ ...item, picked: item.picked.includes(index) ? item.picked.filter(value => value !== index) : [...item.picked, index].sort() })); setCursor(index); return; }
    finish(current, update(item => ({ ...item, picked: [index], custom: '' })));
  }

  useInput((character, key) => {
    if (key.escape) { if (typing) setTyping(false); else onDone(undefined); return; }
    if (typing) return;
    if (key.upArrow) setCursor(value => Math.max(0, value - 1));
    else if (key.downArrow) setCursor(value => Math.min(otherIndex, value + 1));
    else if (key.leftArrow) goTo(Math.max(0, current - 1));
    else if (key.rightArrow || key.tab) goTo(Math.min(questions.length - 1, current + 1));
    else if (character === ' ' && question.multiSelect && cursor < otherIndex) choose(cursor);
    else if (key.return) {
      // In multi-select, Enter confirms the ticked options; on "type" it opens the text field.
      if (question.multiSelect && cursor !== otherIndex) { if (draft.picked.length || draft.custom.trim()) finish(current); else choose(cursor); }
      else choose(cursor);
    } else if (/^[1-9]$/.test(character) && Number(character) <= otherIndex + 1) choose(Number(character) - 1);
  });

  // Header, question, and hints keep their height; only the option list gives way on short terminals.
  return <Box height={height} flexDirection="column" borderStyle="round" borderColor={t.cyan} paddingX={2}>
    <Box gap={1} flexWrap="wrap" flexShrink={0} marginTop={height > 16 ? 1 : 0}>
      <Text color={t.cyan} bold>? {questions.length > 1 ? `${questions.length} questions` : 'Question'}</Text>
      {questions.length > 1 && questions.map((item, index) => <Clickable key={index} onClick={() => goTo(index)}>
        <Text color={index === current ? '#11131C' : answered[index] ? t.green : t.muted} backgroundColor={index === current ? t.cyan : undefined}>
          {` ${answered[index] ? '✓' : index + 1} ${safeText(item.header || `Question ${index + 1}`).slice(0, 16)} `}
        </Text>
      </Clickable>)}
    </Box>
    <Box marginTop={1} flexShrink={0}><Text color={t.text} bold wrap="wrap">{question.question}</Text></Box>
    {question.multiSelect && <Box flexShrink={0}><Text color={t.faint}>Select all that apply · space toggles · enter confirms</Text></Box>}
    <Box flexDirection="column" marginTop={1} flexGrow={1} flexShrink={1} overflow="hidden">
      {question.options.map((option, index) => {
        const active = cursor === index && !typing;
        const picked = draft.picked.includes(index);
        return <Clickable key={index} onClick={() => choose(index)}>
          <Text wrap="truncate-end" backgroundColor={active ? '#262B40' : undefined}>
            <Text color={active ? t.cyan : t.faint}>{active ? '› ' : '  '}</Text>
            <Text color={picked ? t.green : t.faint}>{question.multiSelect ? picked ? '[x] ' : '[ ] ' : `${index + 1}. `}</Text>
            <Text color={active || picked ? t.text : t.muted} bold={active}>{option.label}</Text>
            {option.description && <Text color={t.faint}>  {option.description}</Text>}
          </Text>
        </Clickable>;
      })}
      <Clickable onClick={() => choose(otherIndex)}>
        {typing ? <Box><Text color={t.cyan}>› ✎ </Text><TextInput value={draft.custom} placeholder="Type your answer, then enter"
          onChange={value => update(item => ({ ...item, custom: value.slice(0, 2000) }))}
          onSubmit={() => { if (draft.custom.trim() || draft.picked.length) finish(current); }} /></Box>
          : <Text backgroundColor={cursor === otherIndex ? '#262B40' : undefined}>
            <Text color={cursor === otherIndex ? t.cyan : t.faint}>{cursor === otherIndex ? '› ' : '  '}</Text>
            <Text color={t.faint}>{question.multiSelect ? '[+] ' : `${otherIndex + 1}. `}</Text>
            <Text color={draft.custom ? t.text : t.muted} italic={!draft.custom}>{draft.custom ? safeText(draft.custom) : 'Type something else…'}</Text>
          </Text>}
      </Clickable>
    </Box>
    {questions.some((_item, index) => answered[index]) && questions.length > 1 && <Box flexShrink={0}><Text color={t.faint} wrap="truncate-end">
      Answered: {questions.flatMap((_item, index) => answered[index] ? [`${index + 1}. ${answerText(index)}`] : []).join(' · ')}
    </Text></Box>}
    <Box flexShrink={0} marginBottom={height > 16 ? 1 : 0}><Text color={t.faint} wrap="truncate-end">↑↓ choose · enter select{questions.length > 1 ? ' · ←→ switch question' : ''} · 1-{otherIndex + 1} quick pick · esc skip</Text></Box>
  </Box>;
}
