import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AttrEditor } from '../../../src/ui/editors/index.jsx';

function Harness({ initialAttrs, onChange }) {
  const [attrs, setAttrs] = useState(initialAttrs);
  return (
    <AttrEditor
      attrs={attrs}
      onChange={next => {
        setAttrs(next);
        onChange?.(next);
      }}
    />
  );
}

const priorityAttr = {
  id: 'a_child_priority',
  name: 'priority',
  valueType: 'number',
  defaultValue: 2,
  mutable: false,
  dist: 'Categorical',
  distParams: {
    options: [
      { value: 1, weight: 35 },
      { value: 2, weight: 65 },
    ],
  },
};

describe('AttrEditor - numeric weighted attributes', () => {
  it('renders a numeric Categorical attribute with editable weighted options, not the distribution picker', () => {
    render(<Harness initialAttrs={[priorityAttr]} />);

    expect(screen.getByRole('radio', { name: /^weighted$/i })).toBeChecked();
    expect(screen.getByLabelText('Option 1 value')).toHaveValue(1);
    expect(screen.getByLabelText('Option 1 weight')).toHaveValue(35);
    expect(screen.getByLabelText('Option 2 value')).toHaveValue(2);
    expect(screen.getByLabelText('Option 2 weight')).toHaveValue(65);

    // Readable preview and share bar instead of Categorical([object Object]...).
    expect(screen.getByText(/sampled from weighted options on each arrival/)).toBeInTheDocument();
    expect(screen.queryByText(/\[object Object\]/)).not.toBeInTheDocument();
    expect(screen.getByText(/1 35%/)).toBeInTheDocument();
    expect(screen.getByText(/2 65%/)).toBeInTheDocument();

    // The distribution picker must not appear for a weighted numeric attribute,
    // otherwise it reads as Parametric/Fixed and edits would overwrite the options.
    expect(screen.queryByRole('button', { name: /parametric/i })).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('Fixed')).not.toBeInTheDocument();
  });

  it('edits numeric option values and weights as numbers', () => {
    const onChange = vi.fn();
    render(<Harness initialAttrs={[priorityAttr]} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText('Option 1 weight'), { target: { value: '40' } });
    let options = onChange.mock.calls.at(-1)[0][0].distParams.options;
    expect(options[0]).toEqual({ value: 1, weight: 40 });

    fireEvent.change(screen.getByLabelText('Option 2 value'), { target: { value: '3' } });
    options = onChange.mock.calls.at(-1)[0][0].distParams.options;
    expect(options[1]).toEqual({ value: 3, weight: 65 });
    expect(typeof options[1].value).toBe('number');

    fireEvent.click(screen.getByRole('button', { name: /\+ add option/i }));
    options = onChange.mock.calls.at(-1)[0][0].distParams.options;
    expect(options[2]).toEqual({ value: 4, weight: 50 });
  });

  it('switches a number attribute between Distribution and Weighted modes', () => {
    const onChange = vi.fn();
    render(
      <Harness
        initialAttrs={[{
          id: 'a_priority',
          name: 'priority',
          valueType: 'number',
          defaultValue: 2,
          dist: 'Fixed',
          distParams: { value: '2' },
        }]}
        onChange={onChange}
      />
    );

    expect(screen.getByRole('radio', { name: /^distribution$/i })).toBeChecked();
    expect(screen.getByRole('button', { name: /parametric/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /^weighted$/i }));
    let attrs = onChange.mock.calls.at(-1)[0];
    expect(attrs[0].dist).toBe('Categorical');
    expect(attrs[0].distParams).toEqual({ options: [] });
    expect(screen.queryByRole('button', { name: /parametric/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /\+ add option/i }));
    attrs = onChange.mock.calls.at(-1)[0];
    expect(attrs[0].distParams.options).toEqual([{ value: 1, weight: 50 }]);

    fireEvent.click(screen.getByRole('radio', { name: /^distribution$/i }));
    attrs = onChange.mock.calls.at(-1)[0];
    expect(attrs[0].dist).toBe('Fixed');
    expect(attrs[0].distParams).toEqual({ value: '2' });
  });

  it('keeps string weighted attributes working as before', () => {
    const onChange = vi.fn();
    render(
      <Harness
        initialAttrs={[{
          id: 'a_type',
          name: 'type',
          valueType: 'string',
          defaultValue: 'General',
          dist: 'Categorical',
          distParams: {
            options: [
              { value: 'General', weight: 70 },
              { value: 'Specialist', weight: 30 },
            ],
          },
        }]}
        onChange={onChange}
      />
    );

    expect(screen.getByRole('radio', { name: /^weighted$/i })).toBeChecked();
    expect(screen.getByText(/set from weighted options on each arrival/)).toBeInTheDocument();
    expect(screen.getByText(/General 70%/)).toBeInTheDocument();
    expect(screen.getByText(/Specialist 30%/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /\+ add option/i }));
    const options = onChange.mock.calls.at(-1)[0][0].distParams.options;
    expect(options[2]).toEqual({ value: '', weight: 50 });
  });
});
