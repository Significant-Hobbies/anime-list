import { configureOperatorDatabaseFromArgs } from '../db/operatorClient';
import { refreshSearchSummary } from '../db/searchSummary';

configureOperatorDatabaseFromArgs();
const catalog = await refreshSearchSummary();
console.log('Verified public ranking summary for', catalog.length, 'titles');
