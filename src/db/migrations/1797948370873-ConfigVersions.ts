import type { MigrationInterface, QueryRunner } from "typeorm";

export class ConfigVersions1797948370873 implements MigrationInterface {
    name = 'ConfigVersions1797948370873'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "config_versions" ("version" integer NOT NULL, "config" json NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_6b6c7e6bbe800f79b17991c31c1" PRIMARY KEY ("version"))`);
        await queryRunner.query(`ALTER TABLE "runs" ADD "config_version" integer`);
        await queryRunner.query(`ALTER TABLE "agents" ADD "config_version" integer`);
        await queryRunner.query(`ALTER TABLE "runs" ADD CONSTRAINT "runs_config_fk" FOREIGN KEY ("config_version") REFERENCES "config_versions"("version") ON DELETE NO ACTION ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "runs" DROP CONSTRAINT "runs_config_fk"`);
        await queryRunner.query(`ALTER TABLE "agents" DROP COLUMN "config_version"`);
        await queryRunner.query(`ALTER TABLE "runs" DROP COLUMN "config_version"`);
        await queryRunner.query(`DROP TABLE "config_versions"`);
    }

}
