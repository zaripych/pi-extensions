import { configureDependencies } from 'foundation/testing/harness/configureDependencies'
import { configureHarnesses } from 'foundation/testing/harness/configureHarnesses'
import { withDeps } from 'foundation/testing/harness/withDeps'
import { spawnToFile } from './spawnToFile'

export const setupSpawnToFile = configureHarnesses(
  { inferTypesFrom: { defaultDeps: spawnToFile.defaultDeps } },
  async (userDeps) => {
    const deps = configureDependencies(
      { userDeps },
      { spawn: spawnToFile.defaultDeps.spawn }
    )
    return { ...deps, spawnToFile: withDeps(spawnToFile, deps) }
  }
)
