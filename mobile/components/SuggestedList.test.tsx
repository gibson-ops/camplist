import { fireEvent } from '@testing-library/react-native';
import { renderWithTheme } from '../test/render';
import { SuggestedList } from './SuggestedList';

const lists = [{ id: 'l-shared', name: 'Shared' }];
const seeds = [
  { name: 'Diapers', consumable: true, from: [] },
  { name: 'Wipes', consumable: true, from: [] },
];

/** The review screen is where a suggestion that's nearly right gets fixed instead of unticked. */
describe('SuggestedList', () => {
  it('adds a changed suggestion under its new name and reports what it replaced', async () => {
    const onConfirm = jest.fn();
    const view = await renderWithTheme(
      <SuggestedList seeds={seeds} lists={lists} onConfirm={onConfirm} onSkip={jest.fn()} />,
    );

    await fireEvent.press(view.getByLabelText('Change Diapers'));
    await fireEvent.changeText(view.getByDisplayValue('Diapers'), 'Pull-ups');
    await fireEvent.press(view.getByText('Change'));
    await fireEvent.press(view.getByText('Add 2 items'));

    const [planned, replaced] = onConfirm.mock.calls[0];
    expect(planned.map((item: { seed: { name: string } }) => item.seed.name)).toEqual([
      'Pull-ups',
      'Wipes',
    ]);
    expect(replaced).toEqual(['Diapers']);
  });

  it('still ticks and unticks from the rest of the row', async () => {
    const onConfirm = jest.fn();
    const view = await renderWithTheme(
      <SuggestedList seeds={seeds} lists={lists} onConfirm={onConfirm} onSkip={jest.fn()} />,
    );

    await fireEvent.press(view.getByRole('checkbox', { name: 'Wipes' }));
    await fireEvent.press(view.getByText('Add 1 item'));

    expect(onConfirm.mock.calls[0][1]).toEqual([]);
  });
});
