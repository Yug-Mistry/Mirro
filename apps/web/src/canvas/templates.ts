import type { CreateObjectInput } from '@mirro/shared';

/** Builds the Retro template (Start / Stop / Continue) for single-tx CRDT insertion. */
export function buildRetroTemplate(originX = 80, originY = 80): CreateObjectInput[] {
  const columns = [
    { title: 'Start Doing', color: '#BBF7D0', frameColor: '#F0FDF4', items: ['Pair on tricky PRs', 'Write tests early'] },
    { title: 'Stop Doing', color: '#FECACA', frameColor: '#FEF2F2', items: ['Skipping retros', 'Late scope changes'] },
    { title: 'Continue Doing', color: '#FEF08A', frameColor: '#FEFCE8', items: ['Daily async standups', 'Clear specs'] },
  ];

  const batch: CreateObjectInput[] = [];
  columns.forEach((col, i) => {
    const fx = originX + i * 320;
    const frameId = crypto.randomUUID();
    batch.push({
      id: frameId,
      type: 'frame',
      x: fx,
      y: originY,
      w: 280,
      h: 440,
      text: col.title,
      color: col.frameColor,
    });
    col.items.forEach((text, j) => {
      batch.push({
        type: 'sticky',
        x: fx + 40,
        y: originY + 56 + j * 180,
        w: 200,
        h: 150,
        text,
        color: col.color,
        parentFrameId: frameId,
      });
    });
  });

  return batch;
}

/** Builds the User Journey template for single-tx CRDT insertion. */
export function buildUserJourneyTemplate(originX = 80, originY = 80): CreateObjectInput[] {
  const stages = [
    { title: '1. Discover', note: 'Sees shared board link', color: '#DBEAFE' },
    { title: '2. Onboard', note: 'Joins instantly as guest', color: '#E0E7FF' },
    { title: '3. Collaborate', note: 'Adds stickies live', color: '#FEF08A' },
    { title: '4. Synthesize', note: 'AI clusters themes', color: '#BBF7D0' },
  ];

  const batch: CreateObjectInput[] = [];
  let prevFrameId: string | undefined;

  stages.forEach((stage, i) => {
    const fx = originX + i * 290;
    const frameId = crypto.randomUUID();
    batch.push({
      id: frameId,
      type: 'frame',
      x: fx,
      y: originY,
      w: 250,
      h: 280,
      text: stage.title,
      color: '#F8FAFC',
    });
    batch.push({
      type: 'sticky',
      x: fx + 25,
      y: originY + 64,
      w: 200,
      h: 160,
      text: stage.note,
      color: stage.color,
      parentFrameId: frameId,
    });
    if (prevFrameId) {
      batch.push({
        type: 'connector',
        x: fx - 40,
        y: originY + 140,
        w: 40,
        h: 2,
        text: '',
        fromId: prevFrameId,
        toId: frameId,
      });
    }
    prevFrameId = frameId;
  });

  return batch;
}
