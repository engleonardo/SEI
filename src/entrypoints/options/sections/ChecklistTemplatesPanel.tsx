import { useCallback, useEffect, useState } from 'react';
import type { ChecklistTemplate } from '../../../core/storage/checklist-templates';
import { callRpc, errorMessage } from '../../../core/messaging/client';
import { ChecklistTemplatesManager } from './ChecklistTemplatesManager';
import { type Notice } from './shared';

export function ChecklistTemplatesPanel({
  notify,
}: {
  notify: (notice: Notice) => void;
}) {
  const [templates, setTemplates] = useState<ChecklistTemplate[]>([]);

  const load = useCallback(() => {
    callRpc('checklists:templates', undefined)
      .then((value) => setTemplates(value))
      .catch((cause) => notify({ kind: 'error', text: errorMessage(cause) }));
  }, [notify]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <ChecklistTemplatesManager
      templates={templates}
      onChanged={setTemplates}
      notify={notify}
    />
  );
}
