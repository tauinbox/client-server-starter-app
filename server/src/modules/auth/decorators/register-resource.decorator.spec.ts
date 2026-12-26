import { Reflector } from '@nestjs/core';
import {
  RegisterResource,
  RESOURCE_METADATA_KEY,
  ResourceMetadata
} from './register-resource.decorator';

@RegisterResource({
  name: 'users',
  subject: 'User',
  displayName: 'Users',
  description: 'User accounts management',
  actions: ['read', 'update'],
  conditionalActions: ['update']
})
class DecoratedController {}

describe('RegisterResource decorator', () => {
  let reflector: Reflector;

  beforeEach(() => {
    reflector = new Reflector();
  });

  it('should set metadata on decorated class', () => {
    const meta = reflector.get<ResourceMetadata>(
      RESOURCE_METADATA_KEY,
      DecoratedController
    );

    expect(meta).toEqual({
      name: 'users',
      subject: 'User',
      displayName: 'Users',
      description: 'User accounts management',
      actions: ['read', 'update'],
      conditionalActions: ['update']
    });
  });
});
