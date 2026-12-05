import { evaluate } from './evaluate.js';

const form = document.querySelector('#settings');
const customers = document.querySelector('#customers');
const status = document.querySelector('#status');
let requestId = 0;

function showCustomer(userId, result) {
  const card = document.createElement('article');
  const title = document.createElement('h2');
  title.textContent = `Customer: ${userId}`;
  const checkout = document.createElement('h3');
  checkout.textContent = result.enabled ? 'Express checkout' : 'Standard checkout';
  const description = document.createElement('p');
  description.textContent = result.enabled
    ? 'Review your saved delivery and payment details in one step.'
    : 'Enter delivery and payment details in separate steps.';
  const detail = document.createElement('p');
  detail.textContent = result.available
    ? `Flag version ${result.version} - ${result.reason}`
    : `Flag unavailable: ${result.error} Using standard checkout.`;
  const flow = document.createElement('div');
  const placeOrder = () => {
    flow.replaceChildren();
    const confirmation = document.createElement('p');
    confirmation.textContent = 'Demo order placed. No payment was processed.';
    flow.append(confirmation);
  };
  if (result.enabled) {
    const savedDetails = document.createElement('p');
    savedDetails.textContent = 'Saved details: 123 Example Street, demo card';
    const button = document.createElement('button');
    button.textContent = 'Place demo order';
    button.addEventListener('click', placeOrder);
    flow.append(savedDetails, button);
  } else {
    const delivery = document.createElement('p');
    delivery.textContent = 'Step 1: Delivery to 123 Example Street';
    const next = document.createElement('button');
    next.textContent = 'Next: payment';
    next.addEventListener('click', () => {
      delivery.textContent = 'Step 2: Pay with demo card';
      next.textContent = 'Place demo order';
      next.addEventListener('click', placeOrder, { once: true });
    }, { once: true });
    flow.append(delivery, next);
  }
  card.append(title, checkout, description, detail, flow);
  return card;
}

form.addEventListener('input', () => {
  requestId++;
  customers.replaceChildren();
  status.textContent = 'Settings changed. Refresh checkout views to evaluate them.';
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;
  const currentRequest = ++requestId;
  const data = new FormData(form);
  const flagKey = String(data.get('flagKey')).trim();
  const environment = String(data.get('environment'));
  const country = String(data.get('country')).trim();
  const userIds = [String(data.get('firstUser')).trim(), String(data.get('secondUser')).trim()];
  if (!flagKey || !country || userIds.some((userId) => !userId)) {
    customers.replaceChildren();
    status.textContent = 'Enter a flag key, country, and both customer IDs.';
    return;
  }
  customers.replaceChildren();
  status.textContent = 'Evaluating checkout views...';
  const results = await Promise.all(userIds.map((userId) => evaluate({ flagKey, environment, userId, country })));
  if (currentRequest !== requestId) return;
  customers.replaceChildren(...results.map((result, index) => showCustomer(userIds[index], result)));
  status.textContent = results.every((result) => result.available)
    ? 'Checkout views updated.'
    : 'One or more evaluations failed; standard checkout is shown for those customers.';
});

form.requestSubmit();
