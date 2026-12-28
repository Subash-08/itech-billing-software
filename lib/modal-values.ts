type FormControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
export function modalValues(root: HTMLElement, include: (field: FormControl) => boolean = field => field.closest('[role="dialog"]') === root): string {
  return JSON.stringify(Array.from(root.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input,select,textarea')).filter(include).map((field, index) => {
    if (field instanceof HTMLInputElement && (['submit', 'button', 'search'].includes(field.type) || (field.type === 'hidden' && !field.hasAttribute('data-unsaved-value')))) return null;
    const input = field as HTMLInputElement;
    const value = input.type === 'checkbox' || input.type === 'radio' ? input.checked
      : input.type === 'file' ? Array.from(input.files || []).map(file => [file.name, file.size, file.lastModified])
      : field instanceof HTMLSelectElement && field.multiple ? Array.from(field.selectedOptions).map(option => option.value) : field.value;
    return [field.getAttribute('name') || field.getAttribute('aria-label') || index, value];
  }));
}
