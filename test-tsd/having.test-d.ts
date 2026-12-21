import Knex from '../types';
import { clientConfig, User } from './common';
import { expectType } from 'tsd';

const knex = Knex(clientConfig);

const main = async () => {
  expectType<User[]>(
    await knex<User>('users')
      .groupBy('count')
      .orderBy('name', 'desc')
      .havingNull('age')
  );

  expectType<User[]>(
    await knex<User>('users')
      .groupBy('count')
      .orderBy('name', 'desc')
      .havingNull('age')
      .orHavingNull('name')
  );

  expectType<User[]>(
    await knex<User>('users')
      .groupBy('count')
      .orderBy('name', 'desc')
      .havingNotNull('age')
  );

  expectType<User[]>(
    await knex<User>('users')
      .groupBy('count')
      .orderBy('name', 'desc')
      .havingNotNull('age')
      .orHavingNotNull('name')
  );

  // A subquery as the column, #3490.
  expectType<User[]>(
    await knex<User>('users')
      .groupBy('id')
      .having(
        knex('pets').count('*').where('pets.ownerId', knex.ref('users.id')),
        '>',
        1
      )
      .orHaving(
        knex('pets').count('*').where('pets.ownerId', knex.ref('users.id')),
        '<',
        9
      )
  );
};
