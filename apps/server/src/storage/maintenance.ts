import {
  backupDatabase,
  migrateDatabase,
  resolveDatabasePath,
} from './database.ts'

const path = resolveDatabasePath()
const command = process.argv[2]

if (command === 'migrate') {
  const backup = await migrateDatabase(path)
  if (backup) {
    console.log(`Backup: ${backup}`)
  }
  console.log(`Database is up to date: ${path}`)
} else if (command === 'backup') {
  console.log(await backupDatabase(path))
} else {
  throw new Error('Expected migrate or backup')
}
